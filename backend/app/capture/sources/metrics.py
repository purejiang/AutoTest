"""运行级指标采样（v0.5.1，契约 §7.5.1）。

两类帧率共用同一份 ``kind=metrics`` JSONL 产物与同一报表读取接口，但采样口径分开：

- ``app_fps`` / ``app_janky_pct``：前台应用渲染帧率，默认每 5s 只读一次
  ``dumpsys SurfaceFlinger --timestats``（``capture.app_fps.interval_s``，0 = 关闭额外 adb）。
  采集开始 ``-clear -enable``、每周期取前台包名 + ``-dump``、结束 ``-disable``；按当前前台包名
  匹配 ``layerName``（``SurfaceView[<pkg>/...]``、``VRI-<pkg>/...`` 等），同层相邻 ``totalFrames``
  差 / 实际耗时为区间 FPS，首点、切应用、换层或帧数回退用该层 ``averageFPS``；``app_janky_pct``
  取 ``present2present`` 直方图中 ≥34ms 桶占 ``totalFrames`` 的百分比。
- ``mirror_fps``：镜像编码输出帧率，每 1s 读 ``mirror.get_session(serial)`` 的内存计数
  （``stats()/status()``），不操作设备，不依赖浏览器诊断上报或全局诊断日志。

指标点格式：``{ts, metric, value(number|null), unit, source, dims{...}, reason?}``；
``value=null`` 表示缺口（带 reason），``0`` 是有效值。任一采样失败只写缺口点与
``meta.errors``，不影响 run 终态与设备释放。
"""

from __future__ import annotations

import copy
import json
import re
import threading
import time
from pathlib import Path
from typing import Any

from ... import config
from ...artifacts import artifact_row, safe_serial
from ...db import session_scope
from ...logs import logger
from ...models import now_iso
from . import device_state

APP_FPS_INTERVAL_S = 5
MAX_APP_FPS_INTERVAL_S = 300
MIRROR_FPS_INTERVAL_S = 1
SAMPLE_TIMEOUT_S = 3.0
STOP_JOIN_TIMEOUT_S = 2.0
APP_FPS_SOURCE = "surfaceflinger"
# present2present 直方图里 ≥34ms 的帧视为慢帧（低于约 30 FPS，对齐 Google 慢帧口径）。
SLOW_FRAME_MS = 34
# timestats 约按 1s 聚合；首点前稍等首批层统计，避免刚 enable 时必然无层。
TIMESTATS_WARMUP_S = 0.5

_TIMESTATS_ENABLE_SCRIPT = "dumpsys SurfaceFlinger --timestats -clear -enable"
_TIMESTATS_DISABLE_SCRIPT = "dumpsys SurfaceFlinger --timestats -disable"
_APP_SCRIPT = "\n".join(
    [
        "FOCUS=$(dumpsys window | grep -E 'mCurrentFocus=Window|mFocusedApp=ActivityRecord' "
        "| grep -v '=null' | tail -n 1)",
        "PKG=$(echo \"$FOCUS\" | sed -E 's/.* ([A-Za-z0-9_.]+)\\/[^ ]*.*/\\1/')",
        "echo @@FOCUS; echo \"$FOCUS\"",
        "echo @@PKG; echo \"$PKG\"",
        "echo @@SF; dumpsys SurfaceFlinger --timestats -dump",
    ]
)

_LAYER_NAME_RE = re.compile(r"(?m)^layerName\s*=\s*(.+?)\s*$")
_TOTAL_FRAMES_RE = re.compile(r"(?m)^\s*totalFrames\s*=\s*(\d+)")
_AVERAGE_FPS_RE = re.compile(r"(?m)^\s*averageFPS\s*=\s*([0-9.]+)")
_PRESENT2PRESENT_RE = re.compile(r"present2present histogram is as below:\s*\n([^\n]*)")
_HIST_BUCKET_RE = re.compile(r"(\d+)ms=(\d+)")


def parse_timestats_layers(text: Any) -> list[dict[str, Any]]:
    """解析 ``dumpsys SurfaceFlinger --timestats -dump`` 的按层统计。

    每个 ``layerName =`` 块提取 ``totalFrames``（累计）、``averageFPS``（累计平均）与
    ``present2present`` 直方图 ``{毫秒: 帧数}``；缺失/非法字段为 ``None`` / 空字典。
    """
    raw = str(text or "").replace("\r\n", "\n").replace("\r", "\n")
    matches = list(_LAYER_NAME_RE.finditer(raw))
    layers: list[dict[str, Any]] = []
    for index, match in enumerate(matches):
        end = matches[index + 1].start() if index + 1 < len(matches) else len(raw)
        block = raw[match.end() : end]
        frames_match = _TOTAL_FRAMES_RE.search(block)
        fps_match = _AVERAGE_FPS_RE.search(block)
        average_fps: float | None = None
        if fps_match is not None:
            try:
                average_fps = float(fps_match.group(1))
            except ValueError:
                average_fps = None
        histogram: dict[int, int] = {}
        hist_match = _PRESENT2PRESENT_RE.search(block)
        if hist_match is not None:
            for ms_text, count_text in _HIST_BUCKET_RE.findall(hist_match.group(1)):
                count = int(count_text)
                if count > 0:
                    histogram[int(ms_text)] = count
        layers.append(
            {
                "layer_name": match.group(1).strip(),
                "frames": int(frames_match.group(1)) if frames_match else None,
                "average_fps": average_fps,
                "histogram": histogram,
            }
        )
    return layers


def _layer_matches_package(layer_name: str, package: str) -> bool:
    pattern = rf"(?<![A-Za-z0-9_.]){re.escape(package)}(?![A-Za-z0-9_.])"
    return re.search(pattern, layer_name) is not None


def select_app_layers(
    layers: list[dict[str, Any]], package: str | None
) -> list[dict[str, Any]]:
    """筛出 layerName 含当前前台包名且有 totalFrames 的层。"""
    if not package:
        return []
    return [
        layer
        for layer in layers
        if layer.get("frames") is not None
        and _layer_matches_package(str(layer.get("layer_name") or ""), package)
    ]


def slow_frame_pct(layer: dict[str, Any]) -> float | None:
    """由 present2present 直方图算慢帧占比（≥34ms 桶帧数 / totalFrames × 100）。"""
    total = layer.get("frames")
    histogram = layer.get("histogram") or {}
    if not isinstance(total, int) or total <= 0 or not histogram:
        return None
    slow = sum(count for ms, count in histogram.items() if ms >= SLOW_FRAME_MS)
    return round(slow * 100.0 / total, 2)

_LOCK = threading.RLock()
_ACTIVE: dict[int, MetricsCapture] = {}


def _is_fake(serial: str | None) -> bool:
    return str(serial or "").startswith("fake")


def enabled() -> bool:
    """与 device_state 总开关同开同关。"""
    return device_state.enabled()


def script_enabled(script_settings: Any) -> bool:
    return device_state.script_enabled(script_settings)


def wants_run_capture(script_settings: Any = None) -> bool:
    return device_state.wants_run_capture(script_settings)


def configured_app_fps_interval_s() -> int:
    raw = config.get("capture.app_fps.interval_s", APP_FPS_INTERVAL_S)
    try:
        value = int(raw)
    except (TypeError, ValueError):
        value = APP_FPS_INTERVAL_S
    return max(0, min(MAX_APP_FPS_INTERVAL_S, value))


def _run_adb(args: list[str], timeout_s: float = SAMPLE_TIMEOUT_S) -> Any:
    """adb 执行包装（测试可 monkeypatch）。"""
    from ...android import adb

    return adb.run_adb(list(args), timeout_s=timeout_s)


def _adb_stdout(result: Any) -> str | None:
    """返回成功 stdout；adb 异常/非 0 退出码返回 None。"""
    if isinstance(result, str):
        return result
    try:
        code = int(getattr(result, "code", 1))
    except (TypeError, ValueError):
        code = 1
    if code != 0:
        stderr = str(getattr(result, "stderr", "") or "")[:200]
        raise RuntimeError(f"adb code={code} {stderr}".strip())
    return str(getattr(result, "stdout", "") or "")


class MetricsCapture:
    """单个 run 的运行级指标采集会话。"""

    def __init__(
        self,
        serial: str,
        run_id: int,
        app_fps_interval_s: int | None = None,
        started_by_run: bool = True,
    ) -> None:
        self.serial = str(serial)
        self.run_id = int(run_id)
        self.app_fps_interval_s = (
            configured_app_fps_interval_s()
            if app_fps_interval_s is None
            else max(0, min(MAX_APP_FPS_INTERVAL_S, int(app_fps_interval_s)))
        )
        self.started_by_run = bool(started_by_run)
        self.started = False
        self.path: Path | None = None
        self._file: Any = None
        self._file_lock = threading.RLock()
        self._app_lock = threading.Lock()
        self._mirror_lock = threading.Lock()
        self._stop_lock = threading.Lock()
        self._stop_event = threading.Event()
        self._app_thread: threading.Thread | None = None
        self._mirror_thread: threading.Thread | None = None
        self._stopped = False
        self._closed = False
        self._result: dict[str, Any] | None = None
        self._samples = 0
        self._app_fps_samples = 0
        self._mirror_fps_samples = 0
        self._errors: list[dict[str, str]] = []
        self._last: dict[str, Any] | None = None
        self._perf: dict[str, Any] | None = None
        self._timestats_armed = False
        self._mirror_session_id: str | None = None
        self._started_at = now_iso()
        self._ended_at: str | None = None
        self._started_monotonic = time.monotonic()

    @property
    def active(self) -> bool:
        return self.started and not self._stopped

    @property
    def samples(self) -> int:
        return self._samples

    def size(self) -> int:
        try:
            return self.path.stat().st_size if self.path is not None else 0
        except OSError:
            return 0

    def state(self) -> dict[str, Any]:
        return {
            "serial": self.serial,
            "active": self.active,
            "enabled": enabled(),
            "samples": self._samples,
            "app_fps_samples": self._app_fps_samples,
            "mirror_fps_samples": self._mirror_fps_samples,
            "app_fps_interval_s": self.app_fps_interval_s,
            "mirror_fps_interval_s": MIRROR_FPS_INTERVAL_S,
            "path": str(self.path) if self.path is not None else None,
            "size": self.size(),
            "started_at": self._started_at,
            "ended_at": self._ended_at,
            "run_id": self.run_id,
            "started_by_run": self.started_by_run,
            "errors": list(self._errors),
        }

    def _append(self, point: dict[str, Any]) -> bool:
        line = json.dumps(point, ensure_ascii=False) + "\n"
        with self._file_lock:
            if self._closed or self._file is None:
                return False
            try:
                self._file.write(line)
                self._file.flush()
            except OSError as exc:  # pragma: no cover - 磁盘异常
                logger.warning("metrics point write failed for %s: %s", self.serial, exc)
                return False
            self._samples += 1
            if point.get("metric") == "app_fps":
                self._app_fps_samples += 1
            elif point.get("metric") == "mirror_fps":
                self._mirror_fps_samples += 1
            self._last = copy.deepcopy(point)
            return True

    def _error(self, source: str, message: str) -> None:
        entry = {"source": source, "message": str(message)[:500]}
        self._errors.append(entry)
        logger.warning("metrics %s sample failed for %s: %s", source, self.serial, message)

    def _point(
        self,
        metric: str,
        value: float | int | None,
        unit: str,
        source: str,
        *,
        dims: dict[str, Any] | None = None,
        reason: str | None = None,
        ts: str | None = None,
    ) -> dict[str, Any]:
        point: dict[str, Any] = {
            "ts": ts or now_iso(),
            "metric": metric,
            "value": value,
            "unit": unit,
            "source": source,
            "dims": dict(dims or {}),
        }
        if reason is not None:
            point["reason"] = reason
        return point

    def start(self) -> MetricsCapture:
        try:
            directory = config.artifacts_dir() / "metrics"
            directory.mkdir(parents=True, exist_ok=True)
            timestamp = time.strftime("%Y%m%d_%H%M%S", time.localtime())
            path = directory / (
                f"metrics_{safe_serial(self.serial)}_run{self.run_id}_{timestamp}.jsonl"
            )
            handle = path.open("a", encoding="utf-8")
        except OSError as exc:
            raise RuntimeError(f"metrics file create failed: {exc}") from exc
        with self._file_lock:
            self.path = path
            self._file = handle
        self.started = True
        with _LOCK:
            _ACTIVE[self.run_id] = self
        # 镜像帧率只读内存计数，fake 设备也能采（便于离线联调/测试）。
        self._mirror_thread = threading.Thread(
            target=self._mirror_loop,
            name=f"metrics-mirror-{safe_serial(self.serial)}",
            daemon=True,
        )
        self._mirror_thread.start()
        # fake-* 为内存 FakeDriver：不启动额外 adb 应用帧率线程。
        if self.app_fps_interval_s > 0 and not _is_fake(self.serial):
            self._timestats_arm()
            self._app_thread = threading.Thread(
                target=self._app_loop,
                name=f"metrics-app-fps-{safe_serial(self.serial)}",
                daemon=True,
            )
            self._app_thread.start()
        logger.info(
            "metrics capture started: run=%s serial=%s app_fps_interval_s=%s path=%s",
            self.run_id,
            self.serial,
            self.app_fps_interval_s,
            self.path,
        )
        return self

    # ------------------------------------------------------------ 应用渲染帧率
    def _timestats_arm(self) -> None:
        """开启 SurfaceFlinger timestats 并按本次 run 清空累计统计（失败只记错误，不阻塞启动）。"""
        self._timestats_armed = True
        try:
            _adb_stdout(
                _run_adb(
                    ["-s", self.serial, "shell", _TIMESTATS_ENABLE_SCRIPT],
                    SAMPLE_TIMEOUT_S,
                )
            )
        except Exception as exc:  # noqa: BLE001 - 统计开关失败后续采样自会写缺口
            self._error("app_fps", f"timestats enable: {exc}")

    def _timestats_disarm(self) -> None:
        """关闭 SurfaceFlinger timestats（设备级开关，尽力恢复；失败只告警）。"""
        try:
            _adb_stdout(
                _run_adb(
                    ["-s", self.serial, "shell", _TIMESTATS_DISABLE_SCRIPT],
                    SAMPLE_TIMEOUT_S,
                )
            )
        except Exception as exc:  # noqa: BLE001 - 清理失败不改 run 终态
            logger.warning("timestats disable failed for %s: %s", self.serial, exc)

    def _app_loop(self) -> None:
        interval = float(self.app_fps_interval_s)
        # timestats 按约 1s 聚合；稍等首批层统计，避免首个点必然无层。
        if self._stop_event.wait(min(TIMESTATS_WARMUP_S, interval)):
            return
        while not self._stopped:
            if self._app_lock.acquire(blocking=False):
                try:
                    self._sample_app_fps()
                finally:
                    self._app_lock.release()
            if self._stop_event.wait(interval):
                break

    def _sample_app_fps(self) -> None:
        ts = now_iso()
        try:
            stdout = _adb_stdout(
                _run_adb(["-s", self.serial, "shell", _APP_SCRIPT], SAMPLE_TIMEOUT_S)
            )
        except Exception as exc:  # noqa: BLE001 - adb 失败写缺口点
            self._error("app_fps", str(exc))
            self._append(
                self._point("app_fps", None, "fps", APP_FPS_SOURCE, reason="sample_failed")
            )
            return
        sections = device_state.parse_batch_output(stdout)
        package = device_state.parse_foreground_package(
            sections.get("focus", "")
        ) or device_state.parse_package_name(sections.get("pkg", ""))
        layers = parse_timestats_layers(sections.get("sf", ""))
        candidates = select_app_layers(layers, package)
        mono = time.monotonic()
        previous = self._perf
        elapsed_s: float | None = None
        if previous is not None and previous.get("monotonic") is not None:
            elapsed_s = max(0.0, mono - float(previous["monotonic"]))
        same_package = bool(
            previous and package and previous.get("package") == package
        )
        prev_layers: dict[str, int] = (
            dict(previous.get("layers") or {}) if same_package and previous else {}
        )
        layer: dict[str, Any] | None = None
        fps: float | None = None
        if candidates:
            current = {str(item["layer_name"]): item for item in candidates}
            step_s = elapsed_s if elapsed_s is not None and elapsed_s > 0.2 else None
            # 1) 同层帧数仍在增长：取增长最多的层做区间差值（多窗口/残留层时选活动层）。
            advancing: list[tuple[int, dict[str, Any]]] = []
            if same_package and step_s is not None:
                for name, item in current.items():
                    prev_frames = prev_layers.get(name)
                    if prev_frames is not None and int(item["frames"]) > int(prev_frames):
                        advancing.append((int(item["frames"]) - int(prev_frames), item))
            if advancing and step_s is not None:
                delta, layer = max(
                    advancing, key=lambda pair: (pair[0], int(pair[1]["frames"]))
                )
                fps = round(min(1000.0, max(0.0, delta / step_s)), 1)
            else:
                # 2) 出现新层（切 Activity/重建）→ 用该层 averageFPS 兜底并重置基准。
                new_layers = [
                    item for name, item in current.items() if name not in prev_layers
                ]
                prev_name = str(previous.get("layer") or "") if same_package and previous else ""
                if same_package and new_layers:
                    layer = max(new_layers, key=lambda item: int(item["frames"]))
                elif prev_name and prev_name in current:
                    # 3) 同层帧数未增长：静止画面真实 0 帧；帧数回退则用 averageFPS 兜底。
                    layer = current[prev_name]
                    if step_s is not None:
                        delta = int(layer["frames"]) - int(
                            prev_layers.get(prev_name, layer["frames"])
                        )
                        if delta >= 0:
                            fps = round(min(1000.0, max(0.0, delta / step_s)), 1)
                else:
                    layer = max(current.values(), key=lambda item: int(item["frames"]))
                if fps is None and layer is not None:
                    fps = layer.get("average_fps")
        self._perf = {
            "package": package,
            "layers": {
                str(item["layer_name"]): int(item["frames"])
                for item in candidates
                if item.get("frames") is not None
            },
            "layer": str(layer["layer_name"]) if layer is not None else None,
            "monotonic": mono,
        }
        dims: dict[str, Any] = {
            "package": package,
            "layer": str(layer["layer_name"]) if layer is not None else None,
            "frames": int(layer["frames"]) if layer is not None else None,
            "trigger": "interval",
        }
        if fps is None or layer is None:
            self._append(
                self._point(
                    "app_fps", None, "fps", APP_FPS_SOURCE, dims=dims, reason="unsupported"
                )
            )
            return
        self._append(
            self._point("app_fps", float(fps), "fps", APP_FPS_SOURCE, dims=dims, ts=ts)
        )
        janky = slow_frame_pct(layer)
        if janky is not None:
            self._append(
                self._point(
                    "app_janky_pct",
                    float(janky),
                    "%",
                    APP_FPS_SOURCE,
                    dims={"package": package, "layer": str(layer["layer_name"])},
                    ts=ts,
                )
            )

    # ------------------------------------------------------------ 镜像输出帧率
    def _mirror_loop(self) -> None:
        interval = float(MIRROR_FPS_INTERVAL_S)
        while not self._stop_event.wait(0.0):
            if self._stopped:
                break
            if self._mirror_lock.acquire(blocking=False):
                try:
                    self._sample_mirror_fps()
                finally:
                    self._mirror_lock.release()
            if self._stop_event.wait(interval):
                break

    def _sample_mirror_fps(self) -> None:
        try:
            from ... import mirror

            session = mirror.get_session(self.serial)
            status: dict[str, Any] | None = None
            if session is not None:
                status = session.status()
        except Exception as exc:  # noqa: BLE001 - 镜像读取失败写缺口点
            self._error("mirror_fps", str(exc))
            self._append(
                self._point("mirror_fps", None, "fps", "mirror", reason="sample_failed")
            )
            return
        if status is None:
            self._mirror_session_id = None
            self._append(
                self._point("mirror_fps", None, "fps", "mirror", reason="no_session")
            )
            return
        session_key = str(status.get("session_id") or "")
        dims: dict[str, Any] = {
            "session_id": session_key,
            "max_fps": status.get("max_fps"),
            "width": status.get("width"),
            "height": status.get("height"),
            "scale_pct": status.get("scale_pct"),
            "subscribers": status.get("subscribers"),
            "dropped": status.get("dropped"),
        }
        if status.get("state") != "running":
            self._append(
                self._point("mirror_fps", None, "fps", "mirror", dims=dims, reason="not_running")
            )
            return
        if self._mirror_session_id is not None and session_key != self._mirror_session_id:
            self._mirror_session_id = session_key
            # 只写缺口点并结束本轮，下一轮再恢复有效值，保证曲线明确断线。
            self._append(
                self._point(
                    "mirror_fps", None, "fps", "mirror", dims=dims, reason="session_changed"
                )
            )
            return
        self._mirror_session_id = session_key
        fps = status.get("fps")
        if fps is None:
            self._append(
                self._point("mirror_fps", None, "fps", "mirror", dims=dims, reason="sample_failed")
            )
            return
        self._append(
            self._point("mirror_fps", float(fps), "fps", "mirror", dims=dims)
        )

    # ------------------------------------------------------------ 停止 / 摘要
    def stop(self) -> dict[str, Any] | None:
        with self._stop_lock:
            if self._stopped:
                return copy.deepcopy(self._result)
            self._stopped = True
        self._stop_event.set()
        for thread in (self._app_thread, self._mirror_thread):
            if thread is not None and thread.is_alive():
                thread.join(timeout=STOP_JOIN_TIMEOUT_S)
        if self._timestats_armed:
            self._timestats_disarm()
            self._timestats_armed = False
        with self._file_lock:
            handle = self._file
            self._file = None
            self._closed = True
            if handle is not None:
                try:
                    handle.flush()
                except OSError:
                    pass
                try:
                    handle.close()
                except OSError:  # pragma: no cover
                    pass
        with _LOCK:
            if _ACTIVE.get(self.run_id) is self:
                _ACTIVE.pop(self.run_id, None)
        path = self.path
        size = self.size()
        duration_ms = int((time.monotonic() - self._started_monotonic) * 1000)
        artifact_id: int | None = None
        if path is not None:
            try:
                with session_scope() as db:
                    row = artifact_row(
                        run_id=self.run_id,
                        step_result_id=None,
                        kind="metrics",
                        name=f"metrics {self.serial}",
                        path=path,
                        size=size,
                        meta={
                            "serial": self.serial,
                            "started_at": self._started_at,
                            "duration_ms": duration_ms,
                            "started_by_run": self.started_by_run,
                            "samples": self._samples,
                            "app_fps_samples": self._app_fps_samples,
                            "mirror_fps_samples": self._mirror_fps_samples,
                            "app_fps_interval_s": self.app_fps_interval_s,
                            "mirror_fps_interval_s": MIRROR_FPS_INTERVAL_S,
                            "errors": list(self._errors),
                            "last": copy.deepcopy(self._last),
                        },
                    )
                    db.add(row)
                    db.flush()
                    artifact_id = getattr(row, "id", None)
            except Exception as exc:  # pragma: no cover - 落库失败不丢文件
                logger.warning("metrics artifact row insert failed: %s", exc)
        self._ended_at = now_iso()
        result = {
            "serial": self.serial,
            "started": self.started,
            "active": False,
            "samples": self._samples,
            "app_fps_samples": self._app_fps_samples,
            "mirror_fps_samples": self._mirror_fps_samples,
            "app_fps_interval_s": self.app_fps_interval_s,
            "mirror_fps_interval_s": MIRROR_FPS_INTERVAL_S,
            "started_at": self._started_at,
            "ended_at": self._ended_at,
            "duration_ms": duration_ms,
            "path": str(path) if path is not None else None,
            "size": size,
            "artifact_id": artifact_id,
            "error": None,
        }
        self._result = result
        logger.info(
            "metrics capture stopped: run=%s serial=%s samples=%s path=%s",
            self.run_id,
            self.serial,
            self._samples,
            path,
        )
        return copy.deepcopy(result)


def active_for_run(run_id: int) -> MetricsCapture | None:
    try:
        key = int(run_id)
    except (TypeError, ValueError):
        return None
    with _LOCK:
        capture = _ACTIVE.get(key)
    return capture if capture is not None and capture.active else None


def shutdown_all() -> None:
    with _LOCK:
        captures = list(_ACTIVE.values())
    for capture in captures:
        try:
            capture.stop()
        except Exception as exc:  # pragma: no cover
            logger.warning("metrics shutdown failed for %s: %s", capture.serial, exc)


class MetricsSource:
    """运行级指标的 CaptureSource 适配（RunCollector 编排）。"""

    name = "metrics"

    def wants(self, script_settings: Any) -> bool:
        return wants_run_capture(script_settings)

    def start(self, ctx: Any) -> MetricsCapture | None:
        if not self.wants(getattr(ctx, "script_settings", None)):
            return None
        serial = str(getattr(ctx, "serial", "") or "")
        if not serial:
            raise RuntimeError("metrics capture requires a serial")
        capture = MetricsCapture(
            serial,
            int(ctx.run_id),
            app_fps_interval_s=configured_app_fps_interval_s(),
            started_by_run=True,
        )
        return capture.start()

    def stop(self, handle: Any) -> dict[str, Any] | None:
        if handle is None:
            return None
        try:
            return handle.stop()
        except Exception as exc:  # noqa: BLE001 - 隔离为摘要错误，由 collector 记录
            logger.warning("metrics stop failed: %s", exc)
            return {
                "started": bool(getattr(handle, "started", False)),
                "samples": int(getattr(handle, "_samples", 0) or 0),
                "error": str(exc),
            }

    def snapshot(self, ctx: Any, step_ctx: Any) -> list[Any]:
        return []

    def status(self, ctx: Any) -> dict[str, Any]:
        enabled_flag = enabled()
        wanted = wants_run_capture(getattr(ctx, "script_settings", None))
        capture = active_for_run(int(ctx.run_id))
        if capture is not None and capture.serial == str(ctx.serial):
            return capture.state()
        return {
            "enabled": enabled_flag,
            "requested": bool(wanted),
            "active": False,
            "samples": 0,
            "app_fps_samples": 0,
            "mirror_fps_samples": 0,
            "app_fps_interval_s": configured_app_fps_interval_s(),
            "mirror_fps_interval_s": MIRROR_FPS_INTERVAL_S,
            "path": None,
            "size": 0,
            "started_at": None,
            "ended_at": None,
            "artifact_id": None,
            "error": None,
        }


metrics_source = MetricsSource()

__all__ = [
    "APP_FPS_INTERVAL_S",
    "APP_FPS_SOURCE",
    "MIRROR_FPS_INTERVAL_S",
    "SLOW_FRAME_MS",
    "MetricsCapture",
    "MetricsSource",
    "active_for_run",
    "configured_app_fps_interval_s",
    "enabled",
    "metrics_source",
    "parse_timestats_layers",
    "script_enabled",
    "select_app_layers",
    "shutdown_all",
    "slow_frame_pct",
    "wants_run_capture",
]
