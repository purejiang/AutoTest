"""运行级统一采集器（v0.5.0，契约 §5 / §7.3）。

- ``RunCollector`` 每个 run 一个实例，模块级 ``_ACTIVE: dict[int, RunCollector]`` + ``RLock``；
- attach 顺序 ``device_state → metrics → logcat → network``，shutdown 逆序
  ``network → logcat → metrics → device_state``；全程幂等、异常隔离（任一源失败只记日志与
  errors/error 字段，绝不抛出到引擎）；
- 无论通道是否启用/失败，shutdown 都从 ``_ACTIVE`` 移除并写一条 ``capture_summary``
  运行事件（事件发送失败不影响 shutdown）；
- ``on_step_failure`` 调各源 ``snapshot`` 返回未落库的 Artifact 行列表（由调用方统一
  入库）；没有活跃 collector 时用临时 ctx 遍历默认三源兜底（手动采集/即时采样）；
- ``status`` 返回 ``{run_id, serial, active, channels:{logcat,network,device_state,metrics}}``，
  活跃时实时汇总，结束后读内存 ``_LAST_RUNS``，进程重启后从 DB Run/最新运行级 Artifact
  行还原（不查节点失败 evidence 切片）。
"""

from __future__ import annotations

import copy
import threading
from dataclasses import dataclass, field
from typing import Any, Protocol, runtime_checkable

from sqlalchemy import select

from ..db import session_scope
from ..logs import logger
from ..models import Artifact, Run, now_iso
from .sources import device_state as _device_state
from .sources import logcat as _logcat
from .sources import metrics as _metrics
from .sources import network as _network

CHANNEL_NAMES: tuple[str, ...] = ("logcat", "network", "device_state", "metrics")


@dataclass
class RunCaptureContext:
    run_id: int
    serial: str
    script_settings: Any
    logcat_packages: list[str] = field(default_factory=list)


@dataclass
class StepFailureContext:
    step: Any
    step_result_id: int
    started_iso: str
    address: str


@runtime_checkable
class CaptureSource(Protocol):
    name: str

    def wants(self, script_settings: Any) -> bool: ...

    def start(self, ctx: RunCaptureContext) -> Any | None: ...

    def stop(self, handle: Any) -> dict[str, Any] | None: ...

    def snapshot(self, ctx: RunCaptureContext, step_ctx: StepFailureContext) -> Any: ...

    def status(self, ctx: RunCaptureContext) -> dict[str, Any]: ...


@dataclass
class SourceHandle:
    """collector 登记的源句柄：原始 start 返回值 + 是否真正启动。"""

    source: str
    result: Any
    started: bool


# 默认四源（按启动顺序）；测试可替换 collector.DEFAULT_SOURCES 或传 sources 给 RunCollector。
DEFAULT_SOURCES: tuple[Any, ...] = (
    _device_state.device_state_source,
    _metrics.metrics_source,
    _logcat.logcat_source,
    _network.network_source,
)

_ACTIVE: dict[int, RunCollector] = {}
_LAST_RUNS: dict[int, dict[str, Any]] = {}
_LOCK = threading.RLock()
_MAX_LAST_RUNS = 256


# ================================================================ 小工具
def _as_int(value: Any) -> int | None:
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _error_message(exc: BaseException) -> str:
    text = str(exc).strip()
    return text or type(exc).__name__


def _as_int_value(value: Any, default: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _global_enabled(name: str) -> bool:
    try:
        if name == "logcat":
            return bool(_logcat.enabled())
        if name == "network":
            return bool(_network.available())
        if name == "device_state":
            return bool(_device_state.enabled())
        if name == "metrics":
            return bool(_metrics.enabled())
    except Exception:  # pragma: no cover - 配置读取异常降级
        logger.warning("capture global switch read failed for %s", name, exc_info=True)
    return False


def _result_started(result: Any) -> bool:
    if result is None:
        return False
    flag = getattr(result, "started", None)
    if flag is not None:
        return bool(flag)
    return True


def _empty_channel(name: str, *, enabled: bool | None = None) -> dict[str, Any]:
    channel: dict[str, Any] = {
        "enabled": _global_enabled(name) if enabled is None else bool(enabled),
        "requested": False,
        "active": False,
        "path": None,
        "size": 0,
        "artifact_id": None,
        "started_at": None,
        "ended_at": None,
        "error": None,
    }
    if name == "logcat":
        channel["lines"] = 0
    elif name == "network":
        channel["domain_count"] = 0
        channel["record_count"] = 0
    elif name == "device_state":
        channel["samples"] = 0
    elif name == "metrics":
        channel["samples"] = 0
        channel["app_fps_samples"] = 0
        channel["mirror_fps_samples"] = 0
        channel["app_fps_interval_s"] = _metrics.configured_app_fps_interval_s()
        channel["mirror_fps_interval_s"] = _metrics.MIRROR_FPS_INTERVAL_S
    return channel


def _latest_run_artifact(run_id: int, kind: str) -> dict[str, Any] | None:
    """本 run 对应 kind 的最新运行级 Artifact（排除节点失败 evidence）。"""
    try:
        with session_scope() as db:
            rows = db.scalars(
                select(Artifact)
                .where(Artifact.run_id == int(run_id), Artifact.kind == kind)
                .order_by(Artifact.id.desc())
            ).all()
            for row in rows:
                if row.step_result_id is not None:
                    continue
                meta = row.meta if isinstance(row.meta, dict) else {}
                if meta.get("reason") == "step_failure":
                    continue
                return {
                    "id": row.id,
                    "path": row.path,
                    "size": _as_int_value(row.size, 0),
                    "meta": dict(meta),
                    "created_at": row.created_at,
                }
    except Exception:  # pragma: no cover - DB 异常时继续用停止返回值
        logger.warning(
            "capture artifact lookup failed run=%s kind=%s", run_id, kind, exc_info=True
        )
    return None


# ================================================================ RunCollector
class RunCollector:
    """单个 run 的采集编排器。"""

    def __init__(self, ctx: RunCaptureContext, sources: list[Any] | None = None) -> None:
        self.ctx = ctx
        self.sources: list[Any] = list(DEFAULT_SOURCES) if sources is None else list(sources)
        self.handles: dict[str, SourceHandle] = {}
        self.errors: list[dict[str, str]] = []
        self._channel_errors: dict[str, str] = {}
        self._stopping = False
        self._stop_lock = threading.Lock()

    # ------------------------------------------------------------ 启动
    def _start_sources(self) -> None:
        for source in self.sources:
            name = str(getattr(source, "name", "") or "")
            if not name:
                continue
            try:
                result = source.start(self.ctx)
            except Exception as exc:  # noqa: BLE001 - 单源启动失败隔离
                message = _error_message(exc)
                logger.exception(
                    "capture source %s failed to start (run=%s)", name, self.ctx.run_id
                )
                self.errors.append({"source": name, "message": message})
                self._channel_errors[name] = message
                self.handles[name] = SourceHandle(source=name, result=None, started=False)
                continue
            self.handles[name] = SourceHandle(
                source=name,
                result=result,
                started=_result_started(result),
            )

    # ------------------------------------------------------------ 停止 / 摘要
    def _finish(self, serial_hint: str | None = None) -> dict[str, Any]:
        ctx = self.ctx
        if not ctx.serial and serial_hint:
            ctx.serial = str(serial_hint)
        run_key = int(ctx.run_id)
        now_end = now_iso()
        stop_summaries: dict[str, tuple[dict[str, Any], bool, str | None]] = {}
        # 逆序停止：network → logcat → metrics → device_state
        for source in reversed(self.sources):
            name = str(getattr(source, "name", "") or "")
            if not name:
                continue
            handle = self.handles.get(name)
            raw_handle = handle.result if handle is not None else None
            started_hint = bool(handle.started) if handle is not None else False
            raw: dict[str, Any] = {}
            stop_error: str | None = None
            try:
                stopped = source.stop(raw_handle)
                if isinstance(stopped, dict):
                    raw = dict(stopped)
            except Exception as exc:  # noqa: BLE001 - 单源停止失败隔离
                stop_error = _error_message(exc)
                logger.exception(
                    "capture source %s failed to stop (run=%s)", name, run_key
                )
                self.errors.append({"source": name, "message": stop_error})
                self._channel_errors[name] = stop_error
            stop_summaries[name] = (raw, started_hint, stop_error)

        channels: dict[str, dict[str, Any]] = {}
        for name in CHANNEL_NAMES:
            raw, started_hint, stop_error = stop_summaries.get(name, ({}, False, None))
            artifact = _latest_run_artifact(run_key, name)
            meta = artifact["meta"] if artifact is not None else {}
            error = raw.get("error") or stop_error or self._channel_errors.get(name)
            started = bool(started_hint or raw.get("started") or artifact is not None)
            started_at = meta.get("started_at") or raw.get("started_at")
            ended_at = raw.get("ended_at") or (now_end if started else None)
            path = artifact["path"] if artifact is not None else raw.get("path")
            size = (
                _as_int_value(artifact["size"], 0)
                if artifact is not None
                else _as_int_value(raw.get("size"), 0)
            )
            artifact_id = artifact["id"] if artifact is not None else raw.get("artifact_id")
            channel: dict[str, Any] = {
                "started": started,
                "artifact_id": artifact_id,
                "started_at": started_at,
                "ended_at": ended_at,
                "path": path,
                "size": size,
                "error": error,
            }
            if name == "logcat":
                channel["lines"] = _as_int_value(
                    meta.get("lines", raw.get("lines")), 0
                )
            elif name == "network":
                channel["record_count"] = _as_int_value(
                    meta.get("record_count", raw.get("record_count")), 0
                )
                channel["domain_count"] = _as_int_value(
                    meta.get("domain_count", raw.get("domain_count")), 0
                )
            elif name == "device_state":
                channel["samples"] = _as_int_value(
                    meta.get("samples", raw.get("samples")), 0
                )
            elif name == "metrics":
                channel["samples"] = _as_int_value(
                    meta.get("samples", raw.get("samples")), 0
                )
                channel["app_fps_samples"] = _as_int_value(
                    meta.get("app_fps_samples", raw.get("app_fps_samples")), 0
                )
                channel["mirror_fps_samples"] = _as_int_value(
                    meta.get("mirror_fps_samples", raw.get("mirror_fps_samples")), 0
                )
                channel["app_fps_interval_s"] = _as_int_value(
                    meta.get("app_fps_interval_s", raw.get("app_fps_interval_s")),
                    _metrics.configured_app_fps_interval_s(),
                )
                channel["mirror_fps_interval_s"] = _as_int_value(
                    meta.get("mirror_fps_interval_s", raw.get("mirror_fps_interval_s")),
                    _metrics.MIRROR_FPS_INTERVAL_S,
                )
            channels[name] = channel

        payload: dict[str, Any] = {
            "run_id": run_key,
            "serial": str(ctx.serial or ""),
            "channels": channels,
            "errors": list(self.errors),
        }
        try:
            from ..events import RunEventBus

            RunEventBus.emit(run_key, "capture_summary", payload)
        except Exception:  # noqa: BLE001 - 事件发送失败不影响 shutdown
            logger.warning(
                "capture_summary emit failed (run=%s)", run_key, exc_info=True
            )

        # 生成 status 用的结束摘要（requested 以是否真正采集/有 artifact 为准）
        status_channels: dict[str, dict[str, Any]] = {}
        for name in CHANNEL_NAMES:
            summary = channels[name]
            base = _empty_channel(name)
            base["requested"] = bool(summary.get("started"))
            base["active"] = False
            base["artifact_id"] = summary.get("artifact_id")
            base["started_at"] = summary.get("started_at")
            base["ended_at"] = summary.get("ended_at")
            base["path"] = summary.get("path")
            base["size"] = _as_int_value(summary.get("size"), 0)
            base["error"] = summary.get("error")
            if name == "logcat":
                base["lines"] = _as_int_value(summary.get("lines"), 0)
            elif name == "network":
                base["record_count"] = _as_int_value(summary.get("record_count"), 0)
                base["domain_count"] = _as_int_value(summary.get("domain_count"), 0)
            elif name == "device_state":
                base["samples"] = _as_int_value(summary.get("samples"), 0)
            elif name == "metrics":
                base["samples"] = _as_int_value(summary.get("samples"), 0)
                base["app_fps_samples"] = _as_int_value(summary.get("app_fps_samples"), 0)
                base["mirror_fps_samples"] = _as_int_value(summary.get("mirror_fps_samples"), 0)
                base["app_fps_interval_s"] = _as_int_value(
                    summary.get("app_fps_interval_s"),
                    _metrics.configured_app_fps_interval_s(),
                )
                base["mirror_fps_interval_s"] = _as_int_value(
                    summary.get("mirror_fps_interval_s"),
                    _metrics.MIRROR_FPS_INTERVAL_S,
                )
            status_channels[name] = base
        status_obj: dict[str, Any] = {
            "run_id": run_key,
            "serial": str(ctx.serial or ""),
            "active": False,
            "channels": status_channels,
        }
        with _LOCK:
            _LAST_RUNS[run_key] = copy.deepcopy(status_obj)
            while len(_LAST_RUNS) > _MAX_LAST_RUNS:
                _LAST_RUNS.pop(next(iter(_LAST_RUNS)), None)
        return status_obj

    # ------------------------------------------------------------ 失败快照
    def snapshot_all(
        self, step_ctx: StepFailureContext
    ) -> list[Any]:
        artifacts: list[Any] = []
        for source in list(self.sources):
            name = str(getattr(source, "name", "") or "")
            try:
                result = source.snapshot(self.ctx, step_ctx)
            except Exception as exc:  # noqa: BLE001 - 单源快照失败隔离
                message = _error_message(exc)
                logger.exception(
                    "capture source %s snapshot failed (run=%s)",
                    name,
                    self.ctx.run_id,
                )
                self.errors.append({"source": name, "message": message})
                continue
            if not result:
                continue
            if isinstance(result, (list, tuple)):
                artifacts.extend(result)
            else:
                artifacts.append(result)
        return artifacts


# ================================================================ 模块级入口
def attach(
    run_id: int,
    serial: str,
    script_settings: Any,
    logcat_packages: list[str] | None = None,
) -> RunCollector:
    """为 run 创建并启动采集器；重复 attach 幂等返回已有 collector。"""
    run_key = int(run_id)
    with _LOCK:
        existing = _ACTIVE.get(run_key)
        if existing is not None:
            return existing
        ctx = RunCaptureContext(
            run_id=run_key,
            serial=str(serial or ""),
            script_settings=script_settings,
            logcat_packages=list(logcat_packages or []),
        )
        collector = RunCollector(ctx)
        _ACTIVE[run_key] = collector
    try:
        collector._start_sources()
    except Exception:  # pragma: no cover - _start_sources 已逐源隔离，兜底防漏
        logger.exception("capture collector attach failed (run=%s)", run_key)
    return collector


def shutdown(run_id: int, serial: str | None = None) -> None:
    """停止本 run 的采集器（幂等）：逆序 stop、写 capture_summary、移出注册表。"""
    run_key = _as_int(run_id)
    if run_key is None:
        return
    with _LOCK:
        collector = _ACTIVE.get(run_key)
        if collector is None:
            return
        if collector._stopping:
            return
        collector._stopping = True
    try:
        with collector._stop_lock:
            collector._finish(serial)
    except Exception:  # noqa: BLE001 - shutdown 绝不抛出到引擎
        logger.exception("capture collector shutdown failed (run=%s)", run_key)
    finally:
        with _LOCK:
            if _ACTIVE.get(run_key) is collector:
                _ACTIVE.pop(run_key, None)
        collector._stopping = False


def on_step_failure(
    run_id: int,
    serial: str | None,
    step_ctx: StepFailureContext,
) -> list[Artifact]:
    """节点失败现场：返回各源生成的 Artifact 行（未落库），异常逐源隔离。"""
    run_key = _as_int(run_id)
    if run_key is None:
        return []
    with _LOCK:
        collector = _ACTIVE.get(run_key)
    artifacts: list[Any] = []
    if collector is not None:
        if serial and not collector.ctx.serial:
            collector.ctx.serial = str(serial)
        return collector.snapshot_all(step_ctx)
    ctx = _fallback_context(run_key, serial)
    for source in list(DEFAULT_SOURCES):
        name = str(getattr(source, "name", "") or "")
        try:
            result = source.snapshot(ctx, step_ctx)
        except Exception:  # noqa: BLE001 - 兜底快照失败只告警
            logger.warning(
                "capture fallback snapshot failed source=%s run=%s",
                name,
                run_key,
                exc_info=True,
            )
            continue
        if not result:
            continue
        if isinstance(result, (list, tuple)):
            artifacts.extend(result)
        else:
            artifacts.append(result)
    return artifacts


def _fallback_context(run_id: int, serial: str | None) -> RunCaptureContext:
    """未 attach 时的临时 ctx：从 DB Run 取 serial 与脚本快照 settings 供兜底判断。"""
    serial_text = str(serial or "")
    script_settings: Any = None
    try:
        with session_scope() as db:
            run = db.get(Run, int(run_id))
            if run is not None:
                if not serial_text:
                    serial_text = str(run.device_serial or "")
                snapshot = run.script_snapshot
                if isinstance(snapshot, dict):
                    raw_settings = snapshot.get("settings")
                    if isinstance(raw_settings, dict):
                        script_settings = raw_settings
                    elif raw_settings is not None and hasattr(raw_settings, "model_dump"):
                        script_settings = raw_settings.model_dump()
    except Exception:  # pragma: no cover - DB 异常时仍尝试采集
        logger.warning("capture fallback context read failed run=%s", run_id, exc_info=True)
    return RunCaptureContext(
        run_id=int(run_id),
        serial=serial_text,
        script_settings=script_settings,
        logcat_packages=[],
    )


def status(run_id: int) -> dict[str, Any]:
    """运行采集状态：{run_id, serial, active, channels:{logcat,network,device_state,metrics}}。"""
    run_key = _as_int(run_id)
    if run_key is None:
        return {
            "run_id": run_id,
            "serial": "",
            "active": False,
            "channels": {name: _empty_channel(name) for name in CHANNEL_NAMES},
        }
    with _LOCK:
        collector = _ACTIVE.get(run_key)
        last = _LAST_RUNS.get(run_key)
    if collector is not None:
        live: dict[str, dict[str, Any]] = {}
        for source in list(collector.sources):
            name = str(getattr(source, "name", "") or "")
            if not name:
                continue
            try:
                state = source.status(collector.ctx)
                if not isinstance(state, dict):
                    state = {}
            except Exception:  # noqa: BLE001 - 实时状态读取失败降级
                logger.warning(
                    "capture source %s status failed (run=%s)",
                    name,
                    run_key,
                    exc_info=True,
                )
                state = _empty_channel(name)
            merged = _empty_channel(name)
            merged.update(state)
            live[name] = merged
        channels: dict[str, dict[str, Any]] = {}
        for name in CHANNEL_NAMES:
            channel = live.get(name)
            if channel is None:
                channel = _empty_channel(name)
            channels[name] = channel
        return {
            "run_id": run_key,
            "serial": str(collector.ctx.serial or ""),
            "active": True,
            "channels": channels,
        }
    if last is not None:
        state = copy.deepcopy(last)
        # enabled 始终反映当前全局开关（运行结束后用户可能已切换设置）
        for name in CHANNEL_NAMES:
            channel = state.get("channels", {}).get(name)
            if isinstance(channel, dict):
                channel["enabled"] = _global_enabled(name)
        return state
    return _status_from_db(run_key)


def _status_from_db(run_key: int) -> dict[str, Any]:
    serial = ""
    run_exists = False
    try:
        with session_scope() as db:
            run = db.get(Run, run_key)
            if run is not None:
                run_exists = True
                serial = str(run.device_serial or "")
    except Exception:  # pragma: no cover - DB 异常降级为空状态
        logger.warning("capture status read run failed run=%s", run_key, exc_info=True)
    channels: dict[str, dict[str, Any]] = {}
    for name in CHANNEL_NAMES:
        channel = _empty_channel(name)
        artifact = _latest_run_artifact(run_key, name) if run_exists else None
        if artifact is not None:
            meta = artifact["meta"]
            channel["requested"] = True
            channel["path"] = artifact["path"]
            channel["size"] = _as_int_value(artifact["size"], 0)
            channel["artifact_id"] = artifact["id"]
            channel["started_at"] = meta.get("started_at")
            channel["ended_at"] = artifact.get("created_at")
            if name == "logcat":
                channel["lines"] = _as_int_value(meta.get("lines"), 0)
            elif name == "network":
                channel["record_count"] = _as_int_value(meta.get("record_count"), 0)
                channel["domain_count"] = _as_int_value(meta.get("domain_count"), 0)
            elif name == "device_state":
                channel["samples"] = _as_int_value(meta.get("samples"), 0)
            elif name == "metrics":
                channel["samples"] = _as_int_value(meta.get("samples"), 0)
                channel["app_fps_samples"] = _as_int_value(meta.get("app_fps_samples"), 0)
                channel["mirror_fps_samples"] = _as_int_value(meta.get("mirror_fps_samples"), 0)
                channel["app_fps_interval_s"] = _as_int_value(
                    meta.get("app_fps_interval_s"),
                    _metrics.configured_app_fps_interval_s(),
                )
                channel["mirror_fps_interval_s"] = _as_int_value(
                    meta.get("mirror_fps_interval_s"),
                    _metrics.MIRROR_FPS_INTERVAL_S,
                )
        channels[name] = channel
    return {
        "run_id": run_key,
        "serial": serial,
        "active": False,
        "channels": channels,
    }


def active(run_id: int) -> bool:
    run_key = _as_int(run_id)
    if run_key is None:
        return False
    with _LOCK:
        return run_key in _ACTIVE


def owns_capture(source_name: str, run_id: int) -> bool:
    """该 run 是否拥有指定源的活跃全量采集（日志/域名/设备状态/指标）。"""
    run_key = _as_int(run_id)
    if run_key is None:
        return False
    name = str(source_name or "")
    if name == "metrics":
        try:
            return _metrics.active_for_run(run_key) is not None
        except Exception:  # pragma: no cover
            return False
    if name == "device_state":
        try:
            return bool(_device_state.owns_capture(run_key))
        except Exception:  # pragma: no cover
            return False
    if name == "logcat":
        try:
            captures = list(getattr(_logcat, "_ACTIVE", {}).values())
        except Exception:  # pragma: no cover
            return False
        for capture in captures:
            if (
                getattr(capture, "started_by_run", False)
                and getattr(capture, "run_id", None) == run_key
                and getattr(capture, "running", False)
            ):
                return True
        return False
    if name == "network":
        try:
            captures = list(getattr(_network, "_ACTIVE", {}).values())
        except Exception:  # pragma: no cover
            return False
        for capture in captures:
            if (
                getattr(capture, "started_by_run", False)
                and getattr(capture, "run_id", None) == run_key
                and getattr(capture, "active", False)
            ):
                return True
        return False
    return False


def reset_for_tests() -> None:
    """清理 collector 内存注册表（测试用）。

    只清 collector 自己的 ``_ACTIVE`` / ``_LAST_RUNS``，不停止也不清除 logcat/network
    的手动采集会话与 device_state 最近样本；调用前应先把已 attach 的 run shutdown。
    """
    with _LOCK:
        _ACTIVE.clear()
        _LAST_RUNS.clear()


__all__ = [
    "CaptureSource",
    "RunCaptureContext",
    "RunCollector",
    "SourceHandle",
    "StepFailureContext",
    "active",
    "attach",
    "on_step_failure",
    "owns_capture",
    "reset_for_tests",
    "shutdown",
    "status",
]
