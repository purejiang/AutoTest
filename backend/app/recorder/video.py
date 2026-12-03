"""录制视频：设备端 screenrecord 内部时间分段 + 元数据（v0.2.8）。

设计取舍：
- Android `screenrecord` 单文件上限 180s；这里每段约 170s，用户看到一条连续时间轴；
- 段与段之间会有 0.3~2s 的 pull 空隙，前端内容时间轴负责压缩，不假装视频逐帧连续；
- 默认不限总时长，磁盘不足（recording.video_min_free_mb）或达到可选的
  recording.video_max_minutes 时只停止录屏，录制事件继续；
- 任何录屏失败都不影响录制本身：meta.video.status 标 failed/partial/skipped/disk_full/capped。
- 不引入 ffmpeg：不合并 mp4，前端按 segment 自动续播。
"""

from __future__ import annotations

import shutil
import threading
import time
from pathlib import Path
from typing import Any

from .. import config
from ..db import session_scope
from ..errors import ApiError
from ..logs import logger
from ..models import Recording

SEGMENT_SECONDS = 170
# 提前于设备端 180s 上限停段，避免 screenrecord 已自行退出导致 stop 取不回文件。
SEGMENT_STOP_AT_S = 164
_WAIT_S = 0.5
_STOP_JOIN_S = 20.0


def _now_ms() -> int:
    return int(time.time() * 1000)


def _persist_video_meta(recording_id: str, meta: dict[str, Any]) -> None:
    try:
        with session_scope() as db:
            row = db.get(Recording, str(recording_id))
            if row is None:
                return
            merged = dict(row.meta or {})
            merged["video"] = dict(meta)
            row.meta = merged
    except Exception:  # noqa: BLE001 - 元数据落库失败不能影响录制
        logger.warning("persist recording video meta failed: %s", recording_id, exc_info=True)


class RecordingVideo:
    """录制期间后台维护 screenrecord 分段；由 recorder.session 生命周期调用。"""

    def __init__(
        self,
        recording_id: str,
        serial: str,
        *,
        enabled: bool | None = None,
        segment_seconds: int = SEGMENT_SECONDS,
    ) -> None:
        self.recording_id = str(recording_id)
        self.serial = str(serial)
        self.segment_seconds = max(10, min(int(segment_seconds), 170))
        self.enabled = bool(config.get("recording.video")) if enabled is None else bool(enabled)
        self.meta: dict[str, Any] = {
            "enabled": self.enabled,
            "status": "disabled" if not self.enabled else "starting",
            "error": None,
            "started_at_ms": _now_ms(),
            "segment_seconds": self.segment_seconds,
            "max_minutes": int(config.get("recording.video_max_minutes") or 0),
            "min_free_mb": int(config.get("recording.video_min_free_mb") or 500),
            "total_bytes": 0,
            "segments": [],
        }
        self._lock = threading.RLock()
        self._stop = threading.Event()
        self._paused = threading.Event()
        self._wake = threading.Event()
        self._thread: threading.Thread | None = None
        self._current: Any = None
        self._segment_index = 0
        self._media_start_ms = 0
        self._last_end_ms: int | None = None
        self._screen: list[int] | None = None

    # ------------------------------------------------------------ 生命周期
    def start(self) -> RecordingVideo:
        if not self.enabled:
            self._persist()
            return self
        if self.serial.lower().startswith("fake"):
            self.meta["status"] = "skipped"
            self.meta["error"] = "fake driver"
            self._persist()
            return self
        self._thread = threading.Thread(
            target=self._run,
            name=f"recording-video-{self.recording_id}",
            daemon=True,
        )
        self._thread.start()
        return self

    def pause(self) -> None:
        if not self.enabled:
            return
        self._paused.set()
        self._wake.set()
        self._wait_current_finished(8.0)
        if self.meta["status"] not in ("disk_full", "capped", "failed", "skipped"):
            self.meta["status"] = "paused"
            self._persist()

    def resume(self) -> None:
        if not self.enabled:
            return
        self._paused.clear()
        if self.meta["status"] in ("paused", "partial"):
            self.meta["status"] = "recording"
        self._wake.set()
        self._persist()

    def stop(self) -> None:
        if not self.enabled:
            return
        self._stop.set()
        self._paused.clear()
        self._wake.set()
        thread = self._thread
        if thread is not None and thread.is_alive():
            thread.join(timeout=_STOP_JOIN_S)
        if thread is not None and thread.is_alive():  # pragma: no cover - 设备卡死
            logger.warning("recording video thread did not stop in time: %s", self.recording_id)
        self._finish_status()
        self._persist()

    # ------------------------------------------------------------ 后台线程
    def _run(self) -> None:
        try:
            from ..android.screen import ScreenRecorder  # noqa: PLC0415
        except Exception as exc:  # pragma: no cover - 模块缺失
            self.meta["status"] = "skipped"
            self.meta["error"] = f"screenrecord 不可用: {exc}"
            self._persist()
            return
        if not self._supports_screenrecord():
            self.meta["status"] = "skipped"
            self.meta["error"] = "设备没有 screenrecord（HarmonyOS/EMUI 常见），已改用坐标示意图回放"
            self._persist()
            return
        try:
            while not self._stop.is_set():
                if self._paused.is_set():
                    self._wake.wait(_WAIT_S)
                    self._wake.clear()
                    continue
                reason = self._stop_reason()
                if reason is not None:
                    self.meta["status"] = reason
                    break
                screen = self._probe_screen() or self._screen
                if screen:
                    self._screen = screen
                recorder = ScreenRecorder(self.serial)
                try:
                    target = self._start_segment(recorder, screen)
                except Exception as exc:  # noqa: BLE001
                    self.meta["status"] = "failed"
                    self.meta["error"] = f"segment {self._segment_index} start failed: {exc}"
                    logger.warning("recording video segment start failed: %s", exc)
                    break
                video_screen = list(target) if target else list(screen) if screen else None
                with self._lock:
                    self._current = recorder
                started = _now_ms()
                while not self._stop.is_set() and not self._paused.is_set():
                    elapsed = time.monotonic()
                    _ = elapsed
                    if not recorder.is_running:
                        break
                    if self._segment_elapsed_s(recorder) >= SEGMENT_STOP_AT_S:
                        break
                    self._wake.wait(_WAIT_S)
                    self._wake.clear()
                if not self._finish_segment(recorder, started, video_screen):
                    if self.meta["status"] not in ("paused",):
                        self.meta["status"] = "partial"
                    if self.meta["error"] is None:
                        self.meta["error"] = "segment pull failed"
                    break
                self._segment_index += 1
                if self._paused.is_set():
                    continue
                if self._stop_reason() is not None:
                    self.meta["status"] = self._stop_reason()
                    break
        except Exception as exc:  # noqa: BLE001 - 录屏线程不能带崩录制
            self.meta["status"] = "failed"
            self.meta["error"] = f"{type(exc).__name__}: {exc}"
            logger.warning("recording video thread crashed: %s", exc, exc_info=True)
        finally:
            self._finish_status()
            self._persist()

    def _supports_screenrecord(self) -> bool:
        """部分 ROM（HarmonyOS/EMUI）移除了 screenrecord；提前识别，避免反复失败。"""
        try:
            from ..android import adb

            result = adb.shell(self.serial, "command -v screenrecord", timeout_s=5)
            return bool(str(getattr(result, "stdout", "") or "").strip())
        except Exception:  # adb 异常交给真正启动路径去报错
            return True

    def _segment_elapsed_s(self, recorder: Any) -> float:
        try:
            return float(recorder.elapsed_s)
        except Exception:
            return 0.0

    def _stop_reason(self) -> str | None:
        max_minutes = int(self.meta.get("max_minutes") or 0)
        if max_minutes > 0:
            total_ms = sum(int(seg.get("duration_ms") or 0) for seg in self.meta["segments"])
            if total_ms >= max_minutes * 60_000:
                return "capped"
        min_free_mb = int(self.meta.get("min_free_mb") or 0)
        if min_free_mb > 0:
            try:
                free_mb = shutil.disk_usage(config.artifacts_dir()).free / (1024 * 1024)
                if free_mb < min_free_mb:
                    return "disk_full"
            except OSError:
                pass
        return None

    def _start_segment(self, recorder: Any, screen: list[int] | None) -> tuple[int, int] | None:
        """启动一段；带自定义尺寸失败时自动回退原生分辨率再试一次。"""
        bit_rate = int(config.get("recording.video_bit_rate") or 4_000_000)
        name = f"{self.recording_id}-seg{self._segment_index:03d}"
        target = self._target_size(screen)
        try:
            recorder.start(
                name=name,
                bit_rate=bit_rate,
                time_limit_s=self.segment_seconds + 6,
                size=target,
            )
            return target
        except Exception:  # noqa: BLE001 - 尺寸可能不被编码器接受，回退原生
            if target is None:
                raise
            logger.warning(
                "recording video size %s rejected, retry native: %s",
                target,
                self.recording_id,
                exc_info=True,
            )
            self.meta["size_fallback"] = True
            recorder.start(
                name=name,
                bit_rate=bit_rate,
                time_limit_s=self.segment_seconds + 6,
                size=None,
            )
            return None

    def _target_size(self, screen: list[int] | None) -> tuple[int, int] | None:
        """按 settings recording.video_size 的长边上限算偶数尺寸；None = 原生。"""
        raw = str(config.get("recording.video_size") or "original").strip().lower()
        if raw in ("", "original", "0"):
            return None
        try:
            edge = int(raw)
        except ValueError:
            return None
        if edge <= 0 or not screen or len(screen) < 2:
            return None
        width, height = int(screen[0]), int(screen[1])
        if width < 2 or height < 2:
            return None
        long_edge = max(width, height)
        if long_edge <= edge:
            return None
        scale = edge / long_edge
        target_w = max(2, int(round(width * scale)) // 2 * 2)
        target_h = max(2, int(round(height * scale)) // 2 * 2)
        if target_w >= width or target_h >= height:
            return None
        return (target_w, target_h)

    def _finish_segment(
        self, recorder: Any, started_ms: int, video_screen: list[int] | None = None
    ) -> bool:
        with self._lock:
            self._current = None
        try:
            path, size = recorder.stop()
        except ApiError as exc:
            self.meta["error"] = exc.message
            logger.warning("recording video segment stop failed: %s", exc.message)
            return False
        except Exception as exc:  # noqa: BLE001
            self.meta["error"] = f"{type(exc).__name__}: {exc}"
            logger.warning("recording video segment stop failed: %s", exc)
            return False
        ended_ms = _now_ms()
        duration_ms = max(1, ended_ms - started_ms)
        segment = {
            "index": int(self.meta["segments"][-1]["index"]) + 1 if self.meta["segments"] else 0,
            "path": str(path),
            "url": config.artifact_url(path),
            "size": int(size or 0),
            "capture_started_at_ms": started_ms,
            "capture_ended_at_ms": ended_ms,
            "duration_ms": duration_ms,
            "media_start_ms": self._media_start_ms,
            "gap_before_ms": 0 if self._last_end_ms is None else max(0, started_ms - self._last_end_ms),
            "screen": self._screen,
            "video_screen": video_screen,
        }
        self._media_start_ms += duration_ms
        self._last_end_ms = ended_ms
        self.meta["segments"].append(segment)
        self.meta["total_bytes"] = int(self.meta.get("total_bytes") or 0) + int(size or 0)
        self.meta["status"] = "paused" if self._paused.is_set() else "recording"
        self._persist()
        return True

    def _probe_screen(self) -> list[int] | None:
        try:
            from ..services.device_registry import get_driver

            driver = get_driver(self.serial)
            width, height = driver.wm_size()
            return [int(width), int(height)]
        except Exception:
            return None

    def _wait_current_finished(self, timeout_s: float) -> None:
        deadline = time.monotonic() + timeout_s
        while time.monotonic() < deadline:
            with self._lock:
                current = self._current
            if current is None:
                return
            time.sleep(0.1)

    def _finish_status(self) -> None:
        if not self.enabled:
            return
        if self.meta["status"] in ("failed", "skipped", "disk_full", "capped", "partial"):
            return
        self.meta["status"] = "completed" if self.meta["segments"] else "failed"
        if not self.meta["segments"] and not self.meta["error"]:
            self.meta["error"] = "没有可用视频分段"

    def _persist(self) -> None:
        self.meta["updated_at_ms"] = _now_ms()
        self.meta["total_bytes"] = int(self.meta.get("total_bytes") or 0)
        _persist_video_meta(self.recording_id, self.meta)


def delete_video_files(meta: dict[str, Any]) -> int:
    """删除 meta.video.segments 指向的文件；只删 artifacts 根内路径。返回删除数。"""
    root = config.artifacts_dir().resolve()
    deleted = 0
    for segment in meta.get("segments") or []:
        if not isinstance(segment, dict):
            continue
        raw = segment.get("path")
        if not raw:
            continue
        try:
            path = Path(str(raw)).resolve()
            path.relative_to(root)
        except (ValueError, OSError):
            continue
        try:
            if path.is_file():
                path.unlink()
                deleted += 1
        except OSError:
            continue
    return deleted


def delete_recording_shots(recording_id: str, seqs: list[int] | None = None) -> int:
    """删除录制事件截图；seqs=None 时删整个 shots 目录。仅允许 artifacts 根内。"""
    root = config.artifacts_dir().resolve()
    base = (root / "recordings" / str(recording_id) / "shots").resolve()
    try:
        base.relative_to(root)
    except ValueError:
        return 0
    if seqs is None:
        if base.is_dir():
            try:
                import shutil

                shutil.rmtree(base)
                try:
                    base.parent.rmdir()
                except OSError:
                    pass
                return 1
            except OSError:
                return 0
        return 0
    deleted = 0
    for seq in seqs:
        # 新录制是 .jpg（快速 JPEG 预览），旧录制是 .png；两种都清掉。
        for suffix in (".jpg", ".png"):
            path = (base / f"{int(seq):04d}{suffix}").resolve()
            try:
                path.relative_to(root)
                if path.is_file():
                    path.unlink()
                    deleted += 1
            except (ValueError, OSError):
                continue
    return deleted
