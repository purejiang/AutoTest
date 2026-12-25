"""运行报告生成（契约 §7.5 / §14.5）。

产物为 zip：`index.html`（汇总 + 运行环境 + 节点明细/时间线）、`junit.xml`
（每 step 一个 testcase，整体一个 testsuite；节点证据写 `<system-out>`）、`steps.json`
（`{environment, steps}` 信封）、截图 / 视频、`evidence/`（失败节点的 logcat / 域名 / 设备状态切片）、
`logs/` + `network/` + `device_state/`（运行级采集）。
视频默认排除（`retention.report_exclude_video` 由 API 层决定默认值）；
zip 超过 `retention.report_max_mb` 时删文件并抛 `ApiError("INVALID_ARGUMENT")`。
报告落 `config.reports_dir()`，并 insert `reports` 行。
"""

from __future__ import annotations

import json
import uuid
import zipfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from xml.etree import ElementTree as ET

from jinja2 import Environment, FileSystemLoader, select_autoescape
from sqlalchemy import select

from .. import config
from ..artifacts import safe_artifact_name
from ..db import session_scope
from ..errors import ApiError, not_found
from ..logs import logger
from ..models import Artifact, Report, Run, RunEvent, StepResult, now_iso
from ..run_status import RUN_STATUS_LABELS
from . import query as report_query
from .node_tree import ordered_steps
from .timeline import (
    as_number,
    build_timeline,
    device_state_text,
    format_kb,
    format_pct,
    network_label,
    read_device_state,
    storage_text,
)

_TEMPLATE_DIR = Path(__file__).resolve().parent / "templates"
_ENV = Environment(
    loader=FileSystemLoader(str(_TEMPLATE_DIR)),
    autoescape=select_autoescape(default_for_string=True, default=True),
    trim_blocks=True,
    lstrip_blocks=True,
)

_VIDEO_KINDS = {"video", "screenrecord"}
# 运行级 artifact 只把 logcat/network 当失败节点证据来源；device_state 单独处理：
# step_result_id 为空（正常情况）时进 run_evidence 的 device_state/ 目录。
_EVIDENCE_KINDS = {"logcat", "network"}
_FAILED_STATUSES = {"failed", "error"}
_PREVIEW_LOG_LINES = 80
_PREVIEW_NETWORK_RECORDS = 50
_RUN_DEVICE_STATE_PREVIEW_RECORDS = 30
_STEP_DEVICE_STATE_LIMIT = 50
_NETWORK_TRANSITIONS_PREVIEW = 10
# 报告里每个节点默认只放末尾固定行数；完整文件仍在 zip 内。
_STEP_LOG_PREVIEW_LINES = 80
_STEP_NETWORK_PREVIEW_RECORDS = 50
# 报告展示：状态/事件中文文案；节点内不再重复渲染“节点生命周期”事件（列表行已表达）。
_STATUS_LABELS = {
    **RUN_STATUS_LABELS,
    "passed": "通过",
    "error": "错误",
    "skipped": "跳过",
}
_EVENT_LABELS = {
    "sub_script_started": "子脚本",
    "when_started": "条件检查",
    "when_result": "条件结果",
    "step_retry": "重试",
    "assert_result": "断言",
    "log": "日志",
    "screenshot": "截图",
    "manual_intervention": "人工操作",
    "run_paused": "暂停",
    "run_resumed": "继续",
    "run_stopped": "停止",
    "popup_detected": "弹窗检测",
    "popup_handled": "弹窗处理",
    "boundary_violation": "边界终止",
    "capture_summary": "采集概览",
    "report_failed": "报告生成失败",
}
_HIDDEN_NODE_EVENTS = {
    "step_started",
    "step_finished",
    "step_skipped",
    "sub_script_started",
    "run_started",
    "run_finished",
    "run_state",
}
_KIND_LABELS = {"logcat": "日志", "network": "域名", "event": "操作", "device_state": "设备状态"}
_TRIGGER_LABELS = {"start": "开始", "end": "结束", "interval": "定时", "step_fail": "失败时刻"}


# ================================================================ 小工具
def _safe_filename(name: str, fallback: str) -> str:
    return safe_artifact_name(name, fallback)


def _screenshot_caption(arcname: str) -> str:
    """截图卡片标题：去掉 zip 目录、序号前缀和扩展名，保留可读名称。"""
    name = str(arcname or "").rsplit("/", 1)[-1]
    if "." in name:
        name = name.rsplit(".", 1)[0]
    prefix, sep, rest = name.partition("_")
    if sep and prefix.isdigit() and rest:
        name = rest
    return name or str(arcname or "")


def _iso_seconds(value: str | None) -> float:
    if not value:
        return 0.0
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return 0.0
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed.timestamp()


def _run_duration_ms(run: Run, steps: list[StepResult]) -> int:
    if isinstance(run.summary, dict) and isinstance(run.summary.get("duration_ms"), (int, float)):
        return int(run.summary["duration_ms"])
    if run.started_at and run.ended_at:
        delta = _iso_seconds(run.ended_at) - _iso_seconds(run.started_at)
        if delta > 0:
            return int(delta * 1000)
    return int(sum(int(step.duration_ms or 0) for step in steps))


def _step_summary(steps: list[StepResult], duration_ms: int) -> dict[str, Any]:
    def count(status: str) -> int:
        return sum(1 for step in steps if step.status == status)

    failed = count("failed")
    errors = count("error")
    handled = sum(
        1
        for step in steps
        if isinstance(step.error, dict) and bool(step.error.get("handled"))
    )
    return {
        "total_steps": len(steps),
        "passed_steps": count("passed"),
        "failed_steps": failed,
        "skipped_steps": count("skipped"),
        "error_steps": errors,
        "handled_failed_steps": handled,
        "unhandled_failed_steps": max(0, failed + errors - handled),
        "failed_total": failed + errors,
        "duration_ms": duration_ms,
    }


def _node_event_view(item: dict[str, Any]) -> dict[str, Any]:
    """节点内事件只保留可读摘要：不再把 step_started/finished 的整段 payload 重复塞进报告。"""
    event_type = str(item.get("event_type") or "")
    payload = item.get("raw") if isinstance(item.get("raw"), dict) else {}
    text = ""
    if event_type == "sub_script_started":
        name = payload.get("script_name") or payload.get("script_id") or "子脚本"
        steps = payload.get("steps")
        count = len(steps) if isinstance(steps, list) else 0
        text = f"进入子脚本「{name}」" + (f"，共 {count} 个节点" if count else "")
    elif event_type == "when_result":
        text = str(payload.get("condition_summary") or payload.get("mode") or "")
        met = payload.get("met")
        if met is not None:
            text = f"{text} · {'条件满足' if met else '条件未满足'}".strip(" ·")
    elif event_type == "when_started":
        text = str(payload.get("condition_summary") or payload.get("mode") or "")
    elif event_type == "step_retry":
        attempt = payload.get("attempt")
        text = f"第 {attempt} 次尝试" if attempt else "重试"
        error = payload.get("error")
        if isinstance(error, dict) and error.get("message"):
            text += f"：{error['message']}"
    elif event_type == "assert_result":
        kind = payload.get("kind") or "assert"
        text = f"{kind} · {'通过' if payload.get('passed') else '失败'}"
    elif event_type == "log":
        text = str(payload.get("message") or "")
    elif event_type == "screenshot":
        text = str(payload.get("name") or "")
    elif event_type == "manual_intervention":
        text = str(payload.get("action") or payload.get("text") or "人工操作")
    elif event_type == "popup_detected":
        parts = [f"前台 {payload.get('package') or '未知'}"]
        if payload.get("rule_id"):
            parts.append(f"规则 {payload.get('rule_id')}")
        if payload.get("matched_text"):
            parts.append(f"命中「{payload.get('matched_text')}」")
        text = "检测到弹窗：" + " · ".join(parts)
    elif event_type == "popup_handled":
        action = str(payload.get("action") or "")
        rule_id = str(payload.get("rule_id") or "")
        before = str(payload.get("package_before") or "")
        after = str(payload.get("package_after") or "")
        counts = f"{payload.get('rule_handled_count', 0)}/{payload.get('run_handled_count', 0)}"
        text = (
            f"已处理弹窗：规则 {rule_id} · {action} · {before} → {after}"
            f" · 次数 {counts} · {payload.get('duration_ms', 0)}ms"
        )
    elif event_type == "boundary_violation":
        parts = [f"{payload.get('code') or ''}/{payload.get('reason') or ''}"]
        if payload.get("package"):
            parts.append(f"前台 {payload.get('package')}")
        if payload.get("rule_id"):
            parts.append(f"规则 {payload.get('rule_id')}")
        if payload.get("artifact_id") is not None:
            parts.append(f"截图 #{payload.get('artifact_id')}")
        text = "边界终止：" + " · ".join(parts)
    elif event_type == "capture_summary":
        channels = payload.get("channels") if isinstance(payload.get("channels"), dict) else {}
        parts = []
        logcat = channels.get("logcat") if isinstance(channels.get("logcat"), dict) else {}
        network = channels.get("network") if isinstance(channels.get("network"), dict) else {}
        state = (
            channels.get("device_state")
            if isinstance(channels.get("device_state"), dict)
            else {}
        )
        parts.append(f"日志 {logcat.get('lines', 0)} 行" if logcat.get("started") else "日志 未启用")
        parts.append(
            f"域名 {network.get('domain_count', 0)} 个 / {network.get('record_count', 0)} 条"
            if network.get("started")
            else "域名 未启用"
        )
        parts.append(f"状态 {state.get('samples', 0)} 条" if state.get("started") else "状态 未启用")
        errors = payload.get("errors")
        error_count = len(errors) if isinstance(errors, list) else 0
        if error_count:
            parts.append(f"错误 {error_count} 个")
        text = "采集完成：" + " · ".join(parts)
    elif event_type == "report_failed":
        code = str(payload.get("code") or "")
        message = str(payload.get("message") or "")
        detail = "：".join(part for part in (code, message) if part)
        text = f"报告生成失败：{detail}" if detail else "报告生成失败"
    else:
        text = str(item.get("text") or "")
    text = " ".join(text.split())
    if len(text) > 160:
        text = text[:160] + "…"
    return {
        "ts": _clock_text(item.get("ts")),
        "label": _EVENT_LABELS.get(event_type, event_type or "事件"),
        "text": text or (event_type or "事件"),
    }


def _unassigned_view(item: dict[str, Any]) -> dict[str, Any]:
    """节点外记录：每行一段可读文本，不再透出 JSON payload。"""
    kind = str(item.get("kind") or "")
    if kind == "logcat":
        text = f"[{item.get('level') or '-'}] {item.get('tag') or ''}: {item.get('text') or ''}"
    elif kind == "network":
        target = f"{item.get('host') or ''}:{item.get('port') or ''}{item.get('path') or ''}"
        extra = " ".join(
            str(part)
            for part in (item.get("method"), item.get("status"), item.get("scheme"))
            if part not in (None, "")
        )
        text = f"{target} {extra}".strip()
    elif kind == "device_state":
        text = str(item.get("text") or "") or device_state_text(item)
        if item.get("trigger") == "step_fail":
            text = f"失败时刻 · {text}"
    else:
        view = _node_event_view(item)
        text = f"{view['label']} {view['text']}"
    text = " ".join(text.split())
    if len(text) > 200:
        text = text[:200] + "…"
    return {
        "ts": _clock_text(item.get("ts")),
        "kind_label": _KIND_LABELS.get(kind, kind or "事件"),
        "text": text,
    }


def _resolve_artifact_path(artifact: Artifact) -> Path | None:
    raw = Path(str(artifact.path or ""))
    candidates = [raw]
    if not raw.is_absolute():
        candidates.append(config.artifacts_dir() / raw)
    for candidate in candidates:
        try:
            if candidate.is_file():
                return candidate
        except OSError:  # pragma: no cover - 非法路径
            continue
    return None


def _artifact_extension(path: Path, default: str = ".png") -> str:
    suffix = path.suffix.lower()
    return suffix if suffix and len(suffix) <= 6 else default


def _error_message(error: Any) -> str:
    if isinstance(error, dict):
        message = error.get("message") or error.get("msg")
        if message:
            code = error.get("code")
            return f"[{code}] {message}" if code else str(message)
        return json.dumps(error, ensure_ascii=False)[:500]
    return str(error or "")


def _error_detail(error: Any) -> str:
    if isinstance(error, dict):
        detail = error.get("traceback") or error.get("detail") or error.get("stack")
        if detail:
            return str(detail)
    return _error_message(error)


def _parse_dt(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed


def _display_time(value: str | None) -> str:
    parsed = _parse_dt(value)
    if parsed is None:
        return "-" if not value else str(value)
    return parsed.astimezone().strftime("%Y-%m-%d %H:%M:%S")


def _clock_text(value: str | None) -> str:
    """只显示本地时分秒（日期在报告头/跨天时补出）。"""
    parsed = _parse_dt(value)
    if parsed is None:
        return "—"
    return parsed.astimezone().strftime("%H:%M:%S")


def _clock_ms(value: str | None) -> str:
    parsed = _parse_dt(value)
    if parsed is None:
        return "—"
    local = parsed.astimezone()
    return f"{local.strftime('%H:%M:%S')}.{local.microsecond // 1000:03d}"


def _time_window(started_at: str | None, ended_at: str | None) -> str:
    """节点时间窗：同日用 HH:MM:SS，跨天补 MM-DD，避免每行重复完整日期。"""
    start = _parse_dt(started_at)
    if start is None:
        return "—"
    start_local = start.astimezone()
    end = _parse_dt(ended_at)
    if end is None:
        return f"{start_local.strftime('%H:%M:%S')} → —"
    end_local = end.astimezone()
    if end_local.date() != start_local.date():
        return (
            f"{start_local.strftime('%m-%d %H:%M:%S')} → "
            f"{end_local.strftime('%m-%d %H:%M:%S')}"
        )
    return f"{start_local.strftime('%H:%M:%S')} → {end_local.strftime('%H:%M:%S')}"


def _duration_text(ms: Any) -> str:
    try:
        total = max(0, int(ms or 0))
    except (TypeError, ValueError):
        return "—"
    if total < 1000:
        return f"{total} ms"
    if total < 60_000:
        return f"{total / 1000:.1f} s"
    minutes, seconds = divmod(total // 1000, 60)
    if minutes < 60:
        return f"{minutes}m {seconds}s"
    hours, minutes = divmod(minutes, 60)
    return f"{hours}h {minutes}m"


def _run_view(run: Run) -> dict[str, Any]:
    return {
        "id": run.id,
        "script_id": run.script_id,
        "script_name": run.script_name,
        "device_serial": run.device_serial,
        "status": run.status,
        "started_at": run.started_at,
        "ended_at": run.ended_at,
        "started_at_local": _display_time(run.started_at),
        "ended_at_local": _display_time(run.ended_at),
        "error": _error_message(run.error),
        "summary": run.summary,
        "total_steps": run.total_steps,
        "created_at": run.created_at,
    }


def _read_logcat(path: Path) -> tuple[list[str], int]:
    try:
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:  # pragma: no cover - 读取失败不拖垮报告
        return [], 0
    return lines[-_PREVIEW_LOG_LINES:], len(lines)


def _read_network(path: Path) -> tuple[list[dict[str, Any]], int]:
    records: list[dict[str, Any]] = []
    try:
        for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                item = json.loads(line)
            except json.JSONDecodeError:
                continue
            if isinstance(item, dict):
                records.append(item)
    except OSError:  # pragma: no cover
        return [], 0
    return records[-_PREVIEW_NETWORK_RECORDS:], len(records)


# ================================================================ 设备状态 / 运行环境
def _format_signed_kb(value: Any) -> str:
    """变化量文案：正数带 +、负数带 -；未知返回「—」。"""
    number = as_number(value)
    if number is None:
        return "—"
    if number == 0:
        return "0 KB"
    sign = "+" if number > 0 else "-"
    return f"{sign}{format_kb(abs(number))}"


def _network_env_label(value: Any) -> str:
    key = str(value or "").strip().lower()
    if not key:
        return "—"
    return network_label(key)


_ENV.filters["kb"] = format_kb
_ENV.filters["signed_kb"] = _format_signed_kb
_ENV.filters["clock"] = _clock_text
_ENV.filters["netlabel"] = _network_env_label


def _entry_at(item: dict[str, Any]) -> float:
    try:
        return float(item.get("at"))
    except (TypeError, ValueError):
        return _iso_seconds(item.get("ts"))


def _field(obj: Any, key: str, default: Any = None) -> Any:
    """兼容 ORM 对象 / SimpleNamespace / dict（测试可直接传摘要输入）。"""
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)


def _utc_iso_ms(value: Any) -> str | None:
    parsed = _parse_dt(value)
    if parsed is None:
        return None
    return parsed.astimezone(UTC).isoformat(timespec="milliseconds")


def _device_state_view(
    item: dict[str, Any], *, is_failure: bool, fps_override: float | None = None
) -> dict[str, Any]:
    """把一条设备状态原始条目转成报告展示用的视图（节点表格 / 证据预览共用）。"""
    storage = item.get("storage") if isinstance(item.get("storage"), dict) else None
    network = item.get("network") if isinstance(item.get("network"), dict) else None
    battery = item.get("battery") if isinstance(item.get("battery"), dict) else None
    app = item.get("app") if isinstance(item.get("app"), dict) else None
    trigger = str(item.get("trigger") or "")
    free_kb = as_number(storage.get("free_kb")) if storage else None
    pct = as_number(storage.get("use_pct")) if storage else None
    if free_kb is not None:
        free_text = format_kb(free_kb) + (f" ({format_pct(pct)})" if pct is not None else "")
    elif storage is not None:
        free_text = storage_text(storage)
    else:
        free_text = "—"
    network_type = str(network.get("type") or "").strip().lower() if network else ""
    if network is None:
        label = "—"
    elif not network_type or network_type == "unknown":
        label = "网络未知"
    else:
        label = network_label(network_type)
    if network is not None and network.get("airplane") is True:
        label = f"{label} · 飞行模式" if label != "—" else "飞行模式"
    app_package = str(app.get("package") or "").strip() if app else ""
    pss_kb = as_number(app.get("pss_kb")) if app else None
    rss_kb = as_number(app.get("rss_kb")) if app else None
    fps = fps_override if fps_override is not None else (as_number(app.get("fps")) if app else None)
    frames = as_number(app.get("frames")) if app else None
    janky_pct = as_number(app.get("janky_pct")) if app else None
    memory_text = format_kb(pss_kb) if pss_kb is not None else "—"
    fps_text = "—"
    if fps is not None:
        fps_text = f"{float(fps):.1f}".rstrip("0").rstrip(".") + " fps"
    battery_level = as_number(battery.get("level")) if battery else None
    battery_charging = bool(battery.get("charging")) if battery else False
    battery_text = "—"
    if battery_level is not None:
        battery_text = f"{int(battery_level)}%" + (" · 充电中" if battery_charging else "")
    battery_temp = as_number(battery.get("temperature_c")) if battery else None
    if battery_temp is not None:
        battery_text = ("" if battery_level is None else f"{battery_text} · ") + f"{float(battery_temp):.1f}℃"
    return {
        "ts": item.get("ts"),
        "ts_short": _clock_text(item.get("ts")),
        "trigger": trigger,
        "trigger_label": "失败时刻" if is_failure else _TRIGGER_LABELS.get(trigger, trigger or "—"),
        "text": str(item.get("text") or "") or device_state_text(item),
        "storage": storage,
        "storage_text": storage_text(storage) if storage is not None else "—",
        "free_kb": free_kb,
        "free_text": free_text,
        "network": network,
        "network_type": network_type or "unknown",
        "network_label": label,
        "battery": battery,
        "battery_level": battery_level,
        "battery_charging": battery_charging,
        "battery_text": battery_text,
        "app": app,
        "app_package": app_package or None,
        "pss_kb": pss_kb,
        "rss_kb": rss_kb,
        "memory_text": memory_text,
        "fps": fps,
        "fps_text": fps_text,
        "frames": frames,
        "janky_pct": janky_pct,
        "is_failure": bool(is_failure),
    }


def _evidence_view(artifact: Artifact, source: Path, arcname: str) -> dict[str, Any]:
    """把 logcat / 域名抓包 / 设备状态转成报告里可预览、可下载的证据条目。"""
    entry: dict[str, Any] = {
        "kind": artifact.kind,
        "name": artifact.name or source.name,
        "file": arcname,
        "size": int(artifact.size or 0),
    }
    if artifact.kind == "logcat":
        preview, total = _read_logcat(source)
        entry["lines"] = total
        entry["preview"] = preview
    elif artifact.kind == "device_state":
        entries = read_device_state(source)
        total = len(entries)
        preview = entries[-_RUN_DEVICE_STATE_PREVIEW_RECORDS:]
        entry["records"] = total
        entry["samples"] = total
        entry["preview"] = [
            _device_state_view(item, is_failure=item.get("trigger") == "step_fail")
            for item in preview
        ]
    else:
        preview, total = _read_network(source)
        entry["records"] = total
        entry["preview"] = [
            {**record, "ts_short": _clock_ms(record.get("ts"))} for record in preview
        ]
    return entry


def _failure_device_state(entries: list[dict[str, Any]] | None) -> dict[str, Any] | None:
    """失败时刻快照：优先节点窗口内最后一条 trigger=step_fail，否则窗口内最后一条。"""
    items = [item for item in entries or [] if isinstance(item, dict)]
    if not items:
        return None
    for item in reversed(items):
        if item.get("trigger") == "step_fail":
            return item
    return items[-1]


def _device_state_junit_line(entry: dict[str, Any]) -> str:
    trigger = str(entry.get("trigger") or "")
    label = "失败时刻" if trigger == "step_fail" else "窗口末条"
    text = str(entry.get("text") or "") or device_state_text(entry)
    return f"{_clock_text(entry.get('ts'))} {label} · {text}"


def _device_state_fingerprint(item: dict[str, Any]) -> tuple[Any, ...]:
    """相邻去重指纹：只看存储（used/free/use_pct）、网络类型与电量，忽略 ts/trigger/step 元数据。"""
    storage = item.get("storage") if isinstance(item.get("storage"), dict) else {}
    network = item.get("network") if isinstance(item.get("network"), dict) else {}
    battery = item.get("battery") if isinstance(item.get("battery"), dict) else {}
    return (
        as_number(storage.get("used_kb")),
        as_number(storage.get("free_kb")),
        as_number(storage.get("use_pct")),
        str(network.get("type") or "").strip().lower(),
        as_number(battery.get("level")),
    )


def _step_device_states(
    entries: list[dict[str, Any]], *, failed: bool, fps_override: float | None = None
) -> list[dict[str, Any]]:
    """节点内设备状态：相邻去重（仅保留变化点与最后一条），失败节点保留失败快照，最多 50 条。"""
    items = [item for item in entries or [] if isinstance(item, dict)]
    if not items:
        return []
    failure_snapshot = _failure_device_state(items) if failed else None
    selected: list[dict[str, Any]] = []
    prev_fp: tuple[Any, ...] | None = None
    for index, item in enumerate(items):
        fp = _device_state_fingerprint(item)
        trigger_fail = item.get("trigger") == "step_fail"
        is_last = index == len(items) - 1
        failure_row = failed and failure_snapshot is not None and item is failure_snapshot
        if index == 0 or fp != prev_fp or is_last or trigger_fail or failure_row:
            is_failure = bool(trigger_fail or failure_row)
            selected.append(
                {
                    "view": _device_state_view(
                        item, is_failure=is_failure, fps_override=fps_override
                    ),
                    "is_failure": is_failure,
                    "is_last": is_last,
                }
            )
        prev_fp = fp
    if len(selected) > _STEP_DEVICE_STATE_LIMIT:
        # 上限 50：必须保留失败行与最后一条，其余名额从最近的变化点向前补。
        must = [
            index
            for index, info in enumerate(selected)
            if info["is_failure"] or info["is_last"]
        ]
        chosen = set(must[-_STEP_DEVICE_STATE_LIMIT:])
        remaining = _STEP_DEVICE_STATE_LIMIT - len(chosen)
        if remaining > 0:
            for index in range(len(selected) - 1, -1, -1):
                if index in chosen:
                    continue
                chosen.add(index)
                remaining -= 1
                if remaining == 0:
                    break
        selected = [selected[index] for index in sorted(chosen)]
    return [info["view"] for info in selected]


def _environment_summary(
    device_state_entries: list[dict[str, Any]] | None,
    run: Run,
    artifacts: list[Artifact] | None,
    metrics_summary: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    """聚合运行环境摘要；没有任何设备状态样本时返回 None。

    - `samples` 为全部有效设备状态条目数；`storage.samples` 只统计带可用存储数值的条目；
      `network.disconnected_samples` 统计 `network.type == "none"` 的条目。
    - 网络切换忽略缺失/`unknown` 类型的样本（不影响起止类型、不产生切换）；
      连续相同类型合并，仅保留 `from -> to` 变化点。
    - `started_at` / `ended_at` 为首末样本时间；异常缺失时回退 run 的起止时间。
    """
    entries = sorted(
        [item for item in device_state_entries or [] if isinstance(item, dict)],
        key=_entry_at,
    )
    if not entries:
        return None

    device_info: dict[str, Any] | None = None
    start_device = next(
        (
            item.get("device")
            for item in entries
            if item.get("trigger") == "start" and isinstance(item.get("device"), dict)
        ),
        None,
    )
    if start_device is None:
        start_device = next(
            (item.get("device") for item in entries if isinstance(item.get("device"), dict)),
            None,
        )
    if isinstance(start_device, dict) and any(
        start_device.get(key) is not None for key in ("model", "android", "sdk")
    ):
        device_info = {
            "model": start_device.get("model"),
            "android": start_device.get("android"),
            "sdk": start_device.get("sdk"),
        }
    # 兼容旧/精简 JSONL 未内嵌 device 的情况：运行级 artifact.meta 通常会保存 start 的设备信息。
    if device_info is None:
        for artifact in artifacts or []:
            if str(_field(artifact, "kind", "") or "") != "device_state":
                continue
            meta = _field(artifact, "meta", {}) or {}
            meta_device = meta.get("device") if isinstance(meta, dict) else None
            if isinstance(meta_device, dict) and any(
                meta_device.get(key) is not None for key in ("model", "android", "sdk")
            ):
                device_info = {
                    "model": meta_device.get("model"),
                    "android": meta_device.get("android"),
                    "sdk": meta_device.get("sdk"),
                }
                break

    storage_samples = [
        item
        for item in entries
        if isinstance(item.get("storage"), dict)
        and any(
            as_number(item["storage"].get(key)) is not None
            for key in ("used_kb", "free_kb", "total_kb")
        )
    ]
    storage_summary: dict[str, Any] = {
        "start_used_kb": None,
        "start_free_kb": None,
        "end_used_kb": None,
        "end_free_kb": None,
        "total_kb": None,
        "delta_used_kb": None,
        "min_free_kb": None,
        "min_free_at": None,
        "samples": len(storage_samples),
    }
    if storage_samples:
        first_storage = storage_samples[0]["storage"]
        last_storage = storage_samples[-1]["storage"]
        start_used = as_number(first_storage.get("used_kb"))
        start_free = as_number(first_storage.get("free_kb"))
        end_used = as_number(last_storage.get("used_kb"))
        end_free = as_number(last_storage.get("free_kb"))
        total = as_number(last_storage.get("total_kb"))
        if total is None:
            total = as_number(first_storage.get("total_kb"))
        if total is None:
            total = next(
                (
                    as_number(item["storage"].get("total_kb"))
                    for item in reversed(storage_samples)
                    if as_number(item["storage"].get("total_kb")) is not None
                ),
                None,
            )
        delta_used = (
            end_used - start_used
            if start_used is not None and end_used is not None
            else None
        )
        min_free: int | float | None = None
        min_free_at: str | None = None
        for item in storage_samples:
            free = as_number(item["storage"].get("free_kb"))
            if free is None:
                continue
            if min_free is None or free < min_free:
                min_free = free
                min_free_at = _utc_iso_ms(item.get("ts"))
        storage_summary.update(
            {
                "start_used_kb": start_used,
                "start_free_kb": start_free,
                "end_used_kb": end_used,
                "end_free_kb": end_free,
                "total_kb": total,
                "delta_used_kb": delta_used,
                "min_free_kb": min_free,
                "min_free_at": min_free_at,
            }
        )

    network_entries = [item for item in entries if isinstance(item.get("network"), dict)]
    typed_network: list[tuple[dict[str, Any], str]] = []
    disconnected_samples = 0
    for item in network_entries:
        network = item["network"]
        raw_type = str(network.get("type") or "").strip().lower()
        if raw_type == "none":
            disconnected_samples += 1
        if not raw_type or raw_type == "unknown":
            continue
        typed_network.append((item, raw_type))
    transitions: list[dict[str, Any]] = []
    if typed_network:
        previous_type = typed_network[0][1]
        for item, current_type in typed_network[1:]:
            if current_type == previous_type:
                continue
            transitions.append(
                {
                    "ts": _utc_iso_ms(item.get("ts")),
                    "from": previous_type,
                    "to": current_type,
                }
            )
            previous_type = current_type
    network_summary: dict[str, Any] = {
        "start_type": typed_network[0][1] if typed_network else None,
        "end_type": typed_network[-1][1] if typed_network else None,
        "transitions": transitions,
        "airplane_ever": any(item["network"].get("airplane") is True for item in network_entries),
        "disconnected_samples": disconnected_samples,
    }

    app_entries = [item["app"] for item in entries if isinstance(item.get("app"), dict)]

    def _latest_app_value(key: str) -> Any:
        for app in reversed(app_entries):
            value = app.get(key)
            if value is not None and value != "":
                return value
        return None

    app_pss_values = [
        value
        for value in (as_number(app.get("pss_kb")) for app in app_entries)
        if value is not None
    ]
    app_fps_values = [
        float(value)
        for value in (as_number(app.get("fps")) for app in app_entries)
        if value is not None
    ]
    # v0.5.1：新运行帧率/卡顿率与运行报表同源（metrics 汇总）；旧运行回退 device_state。
    if metrics_summary is None:
        metrics_summary = report_query.metrics_summary_from_artifacts(artifacts or [])
    metric_app = metrics_summary.get("app_fps") if isinstance(metrics_summary, dict) else None
    app_summary: dict[str, Any] = {
        "package": _latest_app_value("package"),
        "pss_kb": app_pss_values[-1] if app_pss_values else None,
        "pss_max_kb": max(app_pss_values) if app_pss_values else None,
        "rss_kb": as_number(_latest_app_value("rss_kb")),
        "fps": (metric_app["fps"] if isinstance(metric_app, dict) and "fps" in metric_app
                else (app_fps_values[-1] if app_fps_values else None)),
        "fps_avg": (metric_app["fps_avg"] if isinstance(metric_app, dict) and "fps_avg" in metric_app
                    else (round(sum(app_fps_values) / len(app_fps_values), 1)
                          if app_fps_values else None)),
        "janky_pct": (
            metrics_summary.get("app_janky_pct")
            if isinstance(metrics_summary, dict) and metrics_summary.get("app_janky_pct") is not None
            else as_number(_latest_app_value("janky_pct"))
        ),
        "samples": sum(
            1
            for app in app_entries
            if any(
                app.get(key) not in (None, "")
                for key in ("package", "pss_kb", "rss_kb", "fps", "frames")
            )
        ),
    }

    battery_entries = [
        item for item in entries if isinstance(item.get("battery"), dict)
        and as_number(item["battery"].get("level")) is not None
    ]
    battery_summary: dict[str, Any] = {
        "start_level": None,
        "end_level": None,
        "min_level": None,
        "min_at": None,
        "charging_samples": 0,
        "charging": False,
        "samples": len(battery_entries),
    }
    temps = [
        float(t) for item in entries
        if isinstance(item.get("battery"), dict)
        and (t := as_number(item["battery"].get("temperature_c"))) is not None
    ]
    if temps:
        battery_summary["max_temp_c"] = round(max(temps), 1)
    if battery_entries:
        levels = [int(as_number(item["battery"].get("level")) or 0) for item in battery_entries]
        min_level = min(levels)
        min_entry = battery_entries[levels.index(min_level)]
        battery_summary.update(
            {
                "start_level": levels[0],
                "end_level": levels[-1],
                "min_level": min_level,
                "min_at": _utc_iso_ms(min_entry.get("ts")),
                "charging_samples": sum(
                    1 for item in battery_entries if item["battery"].get("charging") is True
                ),
                "charging": battery_entries[-1]["battery"].get("charging") is True,
            }
        )

    interval_s = 10
    for artifact in artifacts or []:
        if _field(artifact, "kind") != "device_state":
            continue
        meta = _field(artifact, "meta")
        if not isinstance(meta, dict):
            continue
        value = as_number(meta.get("interval_s"))
        if value is not None and value >= 0:
            interval_s = int(value)
            break

    started_at = _utc_iso_ms(entries[0].get("ts")) or _field(run, "started_at")
    ended_at = _utc_iso_ms(entries[-1].get("ts")) or _field(run, "ended_at")
    return {
        "device": device_info,
        "storage": storage_summary,
        "network": network_summary,
        "app": app_summary,
        "battery": battery_summary,
        "samples": len(entries),
        "interval_s": interval_s,
        "started_at": started_at,
        "ended_at": ended_at,
    }


def _memory_curve(device_state_entries: list[dict[str, Any]] | None) -> dict[str, Any] | None:
    """应用内存 PSS/RSS 内联 SVG 曲线点集（viewBox 0 0 420 92），缺失断开。"""
    items: list[tuple[float, str, int | float | None, int | float | None]] = []
    for item in device_state_entries or []:
        at = _entry_at(item)
        if at is None:
            continue
        app = item.get("app") if isinstance(item.get("app"), dict) else {}
        pss = as_number(app.get("pss_kb"))
        rss = as_number(app.get("rss_kb"))
        # 两者都缺失时保留为断点标记，避免把缺口两侧连成一条线。
        items.append((at, str(item.get("ts") or ""), pss, rss))
    if not items:
        return None
    items.sort(key=lambda row: row[0])
    t0, t1 = items[0][0], items[-1][0]
    span = max(t1 - t0, 0.001)
    peak = max(max(float(row[2] or 0), float(row[3] or 0)) for row in items)
    y_max = max(1024.0, float(int(peak * 1.15 // 1024 + 1) * 1024))
    x_start, x_span = 8.0, 404.0
    y_top, y_bottom = 12.0, 76.0
    out: dict[str, Any] = {
        "pss": [],
        "rss": [],
        "y_max": int(y_max),
        "start": _clock_text(items[0][1]),
        "end": _clock_text(items[-1][1]),
    }
    for field, index in (("pss", 2), ("rss", 3)):
        current: list[dict[str, Any]] = []
        for at, _ts, pss, rss in items:
            value = pss if index == 2 else rss
            if value is None:
                if current:
                    out[field].append(current)
                    current = []
                continue
            x = x_start + (at - t0) / span * x_span if t1 > t0 else 210.0
            y = y_bottom - min(float(value), y_max) / y_max * (y_bottom - y_top)
            current.append({"x": round(x, 1), "y": round(y, 1), "value": value})
        if current:
            out[field].append(current)
    if not out["pss"] and not out["rss"]:
        return None
    return out


def _fps_curve(
    metrics_points: list[dict[str, Any]],
    run_start: datetime | None,
    run_end: datetime | None,
) -> dict[str, Any] | None:
    """应用/镜像双帧率内联 SVG 曲线点集（viewBox 0 0 420 92），按缺口切段、不插值。"""
    if not metrics_points or run_start is None or run_end is None:
        return None
    start_s = run_start.timestamp()
    end_s = max(run_end.timestamp(), start_s + 0.001)
    x_start, x_span = 8.0, 404.0
    y_top, y_bottom = 12.0, 76.0

    segments: dict[str, list[list[dict[str, Any]]]] = {"app_fps": [], "mirror_fps": []}
    max_value = 0.0
    for metric in ("app_fps", "mirror_fps"):
        series = report_query.build_series(metrics_points, metric, interval_s=5)
        gaps = [
            (report_query.parse_iso(gap["start"]), report_query.parse_iso(gap["end"]))
            for gap in series["gaps"]
        ]
        gaps = [
            (start.timestamp(), end.timestamp())
            for start, end in gaps
            if start is not None and end is not None
        ]
        current: list[dict[str, Any]] = []
        prev_at: float | None = None
        for point in series["points"]:
            parsed = report_query.parse_iso(point["ts"])
            at = parsed.timestamp() if parsed else None
            value = point["value"]
            if at is None or value is None:
                if current:
                    segments[metric].append(current)
                    current = []
                prev_at = None
                continue
            if (
                prev_at is not None
                and any(lo is not None and hi is not None and lo < hi and prev_at <= lo and at >= hi for lo, hi in gaps)
            ):
                segments[metric].append(current)
                current = []
            x = x_start + (at - start_s) / (end_s - start_s) * x_span
            max_value = max(max_value, float(value))
            current.append({"x": round(x, 1), "y": 0.0, "value": float(value)})
            prev_at = at
        if current:
            segments[metric].append(current)

    if not segments["app_fps"] and not segments["mirror_fps"]:
        return None
    y_max = max(60.0, float(int(max_value // 10 + 1) * 10))
    for metric_segments in segments.values():
        for segment in metric_segments:
            for point in segment:
                point["y"] = round(y_bottom - min(point["value"], y_max) / y_max * (y_bottom - y_top), 1)
    return {
        "app_fps": segments["app_fps"],
        "mirror_fps": segments["mirror_fps"],
        "y_max": int(y_max),
        "start": _clock_text(run_start.isoformat()),
        "end": _clock_text(run_end.isoformat()),
    }


_STATUS_TONES = {
    "succeeded": "green",
    "failed": "red",
    "partial": "amber",
    "running": "blue",
    "paused": "amber",
    "stopping": "amber",
    "queued": "gray",
    "stopped": "gray",
    "aborted": "red",
    "interrupted": "amber",
}


def _fps_stats(
    metrics_points: list[dict[str, Any]] | None, metric: str
) -> dict[str, float] | None:
    values = [
        float(value)
        for item in metrics_points or []
        if item.get("metric") == metric
        and (value := as_number(item.get("value"))) is not None
    ]
    if not values:
        return None
    return {
        "samples": len(values),
        "avg": sum(values) / len(values),
        "min": min(values),
        "max": max(values),
    }


def _report_cards(
    run: Run | Any,
    summary: dict[str, Any],
    metrics_points: list[dict[str, Any]] | None,
    device_state_entries: list[dict[str, Any]] | None,
    environment: dict[str, Any] | None,
) -> list[dict[str, str]]:
    """离线报告顶部摘要卡：口径与前端 `timeline/lib/summary.ts` 一致。"""
    total = int(summary.get("total_steps") or 0)
    passed = int(summary.get("passed_steps") or 0)
    failed = int(summary.get("failed_steps") or 0) + int(summary.get("error_steps") or 0)
    skipped = int(summary.get("skipped_steps") or 0)
    pass_rate = round(passed * 100 / total) if total > 0 else 0

    app = _fps_stats(metrics_points, "app_fps")
    mirror = _fps_stats(metrics_points, "mirror_fps")
    if app is None:
        legacy_fps = [
            float(value)
            for item in device_state_entries or []
            if isinstance(item.get("app"), dict)
            and (value := as_number(item["app"].get("fps"))) is not None
        ]
        if legacy_fps:
            app = {
                "samples": len(legacy_fps),
                "avg": sum(legacy_fps) / len(legacy_fps),
                "min": min(legacy_fps),
                "max": max(legacy_fps),
            }
    primary = app or mirror
    fps_hint: list[str] = []
    if primary is not None:
        fps_hint.append(f"最低 {primary['min']:.1f}")
    if app is not None and mirror is not None:
        fps_hint.append(f"镜像 均 {mirror['avg']:.1f} / 最低 {mirror['min']:.1f}")

    pss_values = [
        float(value)
        for item in device_state_entries or []
        if isinstance(item.get("app"), dict)
        and (value := as_number(item["app"].get("pss_kb"))) is not None
    ]
    memory_avg = sum(pss_values) / len(pss_values) if pss_values else None
    memory_max = max(pss_values) if pss_values else None

    battery = (
        environment.get("battery")
        if isinstance(environment, dict) and isinstance(environment.get("battery"), dict)
        else {}
    )
    levels = [
        value
        for key in ("start_level", "end_level")
        if (value := as_number(battery.get(key))) is not None
    ]
    battery_delta = (
        levels[1] - levels[0]
        if len(levels) == 2 and battery.get("start_level") is not None
        and battery.get("end_level") is not None
        else None
    )

    cards = [
        {
            "key": "duration",
            "label": "运行时长",
            "swatch": "",
            "value": _duration_text(summary.get("duration_ms")),
            "hint": f"共 {total} 个节点" if total > 0 else "无节点数据",
        },
        {
            "key": "steps",
            "label": "节点结果",
            "swatch": "",
            "value": f"{passed} 通过 / {failed} 失败",
            "hint": f"通过率 {pass_rate}%" + (f" · 跳过 {skipped}" if skipped > 0 else ""),
        },
        {
            "key": "fps",
            "label": "帧率 (fps)",
            "swatch": "app" if app is not None else ("mirror" if mirror is not None else ""),
            "value": f"平均 {primary['avg']:.1f}" if primary is not None else "—",
            "hint": " · ".join(fps_hint) if fps_hint else "本次运行无帧率采样",
        },
        {
            "key": "memory",
            "label": "运存占用 (PSS)",
            "swatch": "track-memory" if pss_values else "",
            "value": f"平均 {format_kb(memory_avg)}" if memory_avg is not None else "—",
            "hint": (
                f"最大 {format_kb(memory_max)} · {len(pss_values)} 个采样点"
                if pss_values
                else "本次运行无内存采样"
            ),
        },
        {
            "key": "battery",
            "label": "电量",
            "swatch": "track-battery" if battery_delta is not None else "",
            "value": (
                f"{int(battery['start_level'])}% → {int(battery['end_level'])}%"
                if battery_delta is not None
                else "—"
            ),
            "hint": (
                f"变化 {battery_delta:+.0f}%"
                if battery_delta is not None
                else "本次运行无电量采样"
            ),
        },
    ]
    _ = run
    return cards


_CHART_WIDTH = 1000
_CHART_HEIGHT = 264
_CHART_LEFT = 56.0
_CHART_RIGHT = 944.0
_CHART_TOP = 18.0
_CHART_BOTTOM = 216.0
_CHART_LANE_Y = 228.0
_CHART_LANE_H = 8.0


def _chart_domain(
    run: Run | Any,
    metrics_points: list[dict[str, Any]] | None,
    device_state_entries: list[dict[str, Any]] | None,
    steps: list[StepResult] | None,
) -> tuple[float, float] | None:
    started = _parse_dt(getattr(run, "started_at", None))
    ended = _parse_dt(getattr(run, "ended_at", None))
    start_s = started.timestamp() if started is not None else None
    end_s = ended.timestamp() if ended is not None else None
    stamps: list[float] = []
    for item in metrics_points or []:
        parsed = report_query.parse_iso(item.get("ts"))
        if parsed is not None:
            stamps.append(parsed.timestamp())
    for item in device_state_entries or []:
        stamp = _iso_seconds(item.get("ts"))
        if stamp > 0:
            stamps.append(stamp)
    for step in steps or []:
        for value in (getattr(step, "started_at", None), getattr(step, "ended_at", None)):
            stamp = _iso_seconds(value)
            if stamp > 0:
                stamps.append(stamp)
    if start_s is None and stamps:
        start_s = min(stamps)
    if end_s is None and stamps:
        end_s = max(stamps)
    if start_s is None or end_s is None:
        return None
    if end_s <= start_s:
        end_s = start_s + 1.0
    return start_s, end_s


def _fps_chart_segments(
    metrics_points: list[dict[str, Any]] | None, metric: str
) -> list[list[tuple[float, float]]]:
    series = report_query.build_series(metrics_points or [], metric, interval_s=5)
    gaps: list[tuple[float, float]] = []
    for gap in series["gaps"]:
        start_dt = report_query.parse_iso(gap.get("start"))
        end_dt = report_query.parse_iso(gap.get("end"))
        if start_dt is not None and end_dt is not None:
            gaps.append((start_dt.timestamp(), end_dt.timestamp()))
    segments: list[list[tuple[float, float]]] = []
    current: list[tuple[float, float]] = []
    prev_at: float | None = None
    for point in series["points"]:
        parsed = report_query.parse_iso(point.get("ts"))
        at = parsed.timestamp() if parsed is not None else None
        value = as_number(point.get("value"))
        if at is None or value is None:
            if current:
                segments.append(current)
                current = []
            prev_at = None
            continue
        if prev_at is not None and any(
            lo < hi and prev_at <= lo and at >= hi for lo, hi in gaps
        ):
            if current:
                segments.append(current)
                current = []
        current.append((at, float(value)))
        prev_at = at
    if current:
        segments.append(current)
    return segments


def _report_chart(
    run: Run | Any,
    steps: list[StepResult],
    metrics_points: list[dict[str, Any]] | None,
    device_state_entries: list[dict[str, Any]] | None,
) -> dict[str, Any] | None:
    """离线报告合并曲线（应用帧率 + 内存 PSS）与节点色带/泳道，坐标已算好供内联 SVG 使用。"""
    domain = _chart_domain(run, metrics_points, device_state_entries, steps)
    if domain is None:
        return None
    start_s, end_s = domain
    span = max(end_s - start_s, 0.001)

    def x_of(stamp: float) -> float:
        clamped = min(max(stamp, start_s), end_s)
        return round(_CHART_LEFT + (clamped - start_s) / span * (_CHART_RIGHT - _CHART_LEFT), 1)

    app_raw = _fps_chart_segments(metrics_points, "app_fps")
    memory_items: list[tuple[float, float | None]] = []
    for item in sorted(
        (entry for entry in device_state_entries or [] if isinstance(entry, dict)),
        key=_entry_at,
    ):
        stamp = _iso_seconds(item.get("ts"))
        if stamp <= 0:
            continue
        app = item.get("app") if isinstance(item.get("app"), dict) else {}
        memory_items.append((stamp, as_number(app.get("pss_kb"))))
    memory_raw: list[list[tuple[float, float]]] = []
    current: list[tuple[float, float]] = []
    for stamp, value in memory_items:
        if value is None:
            if current:
                memory_raw.append(current)
                current = []
            continue
        current.append((stamp, float(value)))
    if current:
        memory_raw.append(current)

    if not app_raw and not memory_raw:
        return None

    app_max = max((value for seg in app_raw for _, value in seg), default=0.0)
    app_y_max = max(60.0, float(int(app_max // 10 + 1) * 10)) if app_raw else 60.0
    mem_max = max((value for seg in memory_raw for _, value in seg), default=0.0)
    mem_y_max = (
        max(1024.0, float(int(mem_max * 1.15 // 1024 + 1) * 1024)) if memory_raw else 1024.0
    )

    def map_segments(
        raw: list[list[tuple[float, float]]], y_max: float
    ) -> list[list[dict[str, float]]]:
        mapped: list[list[dict[str, float]]] = []
        for seg in raw:
            mapped.append(
                [
                    {
                        "x": x_of(stamp),
                        "y": round(
                            _CHART_BOTTOM - min(value, y_max) / y_max * (_CHART_BOTTOM - _CHART_TOP),
                            1,
                        ),
                        "value": round(value, 1),
                    }
                    for stamp, value in seg
                ]
            )
        return mapped

    bands: list[dict[str, Any]] = []
    lanes: list[dict[str, Any]] = []
    for step, _depth, _sub_script_name, node_address in ordered_steps(steps or []):
        started = _iso_seconds(step.started_at)
        ended = _iso_seconds(step.ended_at)
        if started <= 0:
            continue
        before_ms = 0.0
        timing = (
            step.output.get("timing") if isinstance(getattr(step, "output", None), dict) else None
        )
        if isinstance(timing, dict):
            raw_before = as_number(timing.get("before_wait_ms"))
            if raw_before is not None:
                before_ms = max(0.0, float(raw_before))
        win_start = started - before_ms / 1000.0
        win_end = (
            ended
            if ended > win_start
            else started + max(0.001, float(getattr(step, "duration_ms", 0) or 0) / 1000.0)
        )
        lo = max(start_s, min(win_start, win_end))
        hi = min(end_s, max(win_start, win_end))
        if hi <= lo:
            continue
        x1 = x_of(lo)
        x2 = x_of(hi)
        status = str(step.status or "")
        title = (
            f"{node_address} {step.step_name or step.step_id} · "
            f"{_STATUS_LABELS.get(status, status)} · {_duration_text(step.duration_ms)}"
        )
        bands.append(
            {
                "x": x1,
                "width": round(max(1.0, x2 - x1), 1),
                "failed": status in _FAILED_STATUSES,
                "title": title,
            }
        )
        lanes.append(
            {
                "x": x1,
                "width": round(max(1.0, x2 - x1), 1),
                "tone": "fail" if status in _FAILED_STATUSES else ("warn" if status == "skipped" else "pass"),
                "title": title,
            }
        )

    start_dt = datetime.fromtimestamp(start_s, tz=UTC)
    end_dt = datetime.fromtimestamp(end_s, tz=UTC)
    return {
        "width": _CHART_WIDTH,
        "height": _CHART_HEIGHT,
        "plot_left": _CHART_LEFT,
        "plot_right": _CHART_RIGHT,
        "plot_top": _CHART_TOP,
        "plot_mid": round((_CHART_TOP + _CHART_BOTTOM) / 2, 1),
        "plot_bottom": _CHART_BOTTOM,
        "lane_y": _CHART_LANE_Y,
        "lane_h": _CHART_LANE_H,
        "app": {
            "has_data": bool(app_raw),
            "segments": map_segments(app_raw, app_y_max),
            "y_max": int(app_y_max),
        },
        "memory": {
            "has_data": bool(memory_raw),
            "segments": map_segments(memory_raw, mem_y_max),
            "y_max_mb": int(round(mem_y_max / 1024)),
        },
        "bands": bands,
        "lanes": lanes,
        "start": _clock_text(start_dt.isoformat()),
        "end": _clock_text(end_dt.isoformat()),
    }


# ================================================================ junit.xml
def _junit_xml(
    run: Run,
    steps: list[StepResult],
    summary: dict[str, Any],
    evidence_map: dict[int, list[dict[str, Any]]] | None = None,
    device_state_map: dict[int, list[dict[str, Any]]] | None = None,
) -> bytes:
    evidence_map = evidence_map or {}
    device_state_map = device_state_map or {}
    address_by_id = {
        int(step.id): address for step, _depth, _target, address in ordered_steps(steps)
    }
    suite = ET.Element(
        "testsuite",
        {
            "name": run.script_name or f"run-{run.id}",
            "tests": str(len(steps)),
            "failures": str(summary.get("failed_steps", 0)),
            "errors": str(summary.get("error_steps", 0)),
            "skipped": str(summary.get("skipped_steps", 0)),
            "time": f"{int(summary.get('duration_ms', 0)) / 1000:.3f}",
            "timestamp": run.started_at or run.created_at or "",
        },
    )
    for step in steps:
        address = address_by_id.get(int(step.id), str(step.step_index + 1))
        case = ET.SubElement(
            suite,
            "testcase",
            {
                "classname": step.step_type or "autotest",
                "name": f"{address} {step.step_name or step.step_id or f'step-{step.step_index}'}",
                "time": f"{int(step.duration_ms or 0) / 1000:.3f}",
            },
        )
        if step.status in _FAILED_STATUSES:
            node_name = "failure" if step.status == "failed" else "error"
            node = ET.SubElement(case, node_name, {"message": _error_message(step.error)})
            node.text = _error_detail(step.error)
        elif step.status == "skipped":
            ET.SubElement(case, "skipped", {"message": _error_message(step.error) or "skipped"})
        evidence = evidence_map.get(step.id)
        lines: list[str] = []
        for item in evidence or []:
            if item["kind"] == "logcat":
                lines.append(f"--- logcat（共 {item.get('lines', 0)} 行，末尾预览）---")
                lines.extend(str(line) for line in item.get("preview", []))
            elif item["kind"] == "network":
                lines.append(f"--- network domains（共 {item.get('records', 0)} 条，末尾预览）---")
                for record in item.get("preview", []):
                    lines.append(
                        f"{record.get('ts', '')} {record.get('host', '')}:"
                        f"{record.get('port', '')} {record.get('scheme', '')}".strip()
                    )
            elif item["kind"] == "device_state":
                lines.append(
                    f"--- device state（共 {item.get('records', 0)} 条，末尾预览）---"
                )
                for record in item.get("preview", []):
                    lines.append(
                        f"{record.get('ts_short', '')} {record.get('text', '')}".strip()
                    )
        if step.status in _FAILED_STATUSES:
            snapshot = _failure_device_state(device_state_map.get(step.id))
            if snapshot is not None:
                lines.append("--- device state（失败时刻）---")
                lines.append(_device_state_junit_line(snapshot))
        if lines:
            ET.SubElement(case, "system-out").text = "\n".join(lines)
    ET.indent(suite, space="  ")
    return ET.tostring(suite, encoding="utf-8", xml_declaration=True)


# ================================================================ steps.json
def _steps_payload(
    run: Run,
    steps: list[StepResult],
    screenshot_map: dict[int, list[str]],
    evidence_map: dict[int, list[dict[str, Any]]],
    timeline_map: dict[int, dict[str, list[dict[str, Any]]]] | None = None,
    environment: dict[str, Any] | None = None,
    metrics_summary: dict[str, Any] | None = None,
) -> dict[str, Any]:
    timeline_map = timeline_map or {}
    address_by_id = {
        int(step.id): address for step, _depth, _target, address in ordered_steps(steps)
    }
    payload: list[dict[str, Any]] = []
    for step in steps:
        payload.append(
            {
                "run_id": run.id,
                "step_id": step.step_id,
                "step_name": step.step_name,
                "step_type": step.step_type,
                "step_index": step.step_index,
                "node_address": address_by_id.get(int(step.id), str(step.step_index + 1)),
                "status": step.status,
                "handled": bool(
                    isinstance(step.error, dict) and step.error.get("handled")
                ),
                "attempts": step.attempts,
                "started_at": step.started_at,
                "ended_at": step.ended_at,
                "started_at_local": _display_time(step.started_at),
                "ended_at_local": _display_time(step.ended_at),
                "duration_ms": step.duration_ms,
                "error": step.error,
                "output": step.output,
                "sub_script": (step.output or {}).get("sub_script") if isinstance(step.output, dict) else None,
                "depth": int((((step.output or {}).get("sub_script") or {}).get("depth") or 0) if isinstance(step.output, dict) else 0),
                "screenshots": screenshot_map.get(step.id, []),
                "evidence": evidence_map.get(step.id, []),
                "timeline": {
                    "logcat": timeline_map.get(int(step.id), {}).get("logcat", []),
                    "network": timeline_map.get(int(step.id), {}).get("network", []),
                    "events": timeline_map.get(int(step.id), {}).get("event", []),
                    "device_state": timeline_map.get(int(step.id), {}).get("device_state", []),
                },
            }
        )
    return {"environment": environment, "steps": payload, "metrics": metrics_summary}


# ================================================================ 报告主流程
def build_report(run_id: int, include_video: bool = False) -> dict[str, Any]:
    """生成 zip 报告并落库；返回 {"report_id","path","size","url"}（另含 summary 扩展）。"""
    run_id = int(run_id)
    with session_scope() as db:
        run = db.get(Run, run_id)
        if run is None:
            raise not_found("run", run_id)
        steps = list(
            db.scalars(
                select(StepResult)
                .where(StepResult.run_id == run_id)
                .order_by(StepResult.step_index, StepResult.id)
            )
        )
        artifacts = list(db.scalars(select(Artifact).where(Artifact.run_id == run_id).order_by(Artifact.id)))
        run_events = list(
            db.scalars(select(RunEvent).where(RunEvent.run_id == run_id).order_by(RunEvent.seq))
        )

    duration_ms = _run_duration_ms(run, steps)
    summary = _step_summary(steps, duration_ms)
    summary["include_video"] = bool(include_video)
    # 运行级 summary 只统计 root 节点结果（子脚本内部节点不重复计入），
    # handled 计数以它为准，避免报告把容器和内部失败节点各数一次。
    if isinstance(run.summary, dict):
        for key in ("handled_failed_steps", "unhandled_failed_steps"):
            if key in run.summary:
                summary[key] = int(run.summary.get(key) or 0)

    step_by_result_id = {int(step.id): step for step in steps}
    screenshot_entries: list[tuple[Artifact, Path, str]] = []
    video_entries: list[tuple[Artifact, Path, str]] = []
    evidence_files: dict[int, list[tuple[Path, str]]] = {}
    evidence_map: dict[int, list[dict[str, Any]]] = {}
    run_evidence_files: list[tuple[Path, str]] = []
    run_evidence: list[dict[str, Any]] = []
    timeline_logcat_paths: list[Path] = []
    timeline_network_paths: list[Path] = []
    timeline_device_state_paths: list[Path] = []
    for artifact in artifacts:
        if artifact.kind == "screenshot":
            source = _resolve_artifact_path(artifact)
            if source is None:
                continue
            fallback = f"artifact_{artifact.id}"
            filename = (
                f"{len(screenshot_entries) + 1:03d}_"
                f"{_safe_filename(artifact.name, fallback)}{_artifact_extension(source)}"
            )
            screenshot_entries.append((artifact, source, f"screenshots/{filename}"))
        elif include_video and artifact.kind in _VIDEO_KINDS:
            source = _resolve_artifact_path(artifact)
            if source is None:
                continue
            fallback = f"artifact_{artifact.id}"
            filename = (
                f"{len(video_entries) + 1:03d}_"
                f"{_safe_filename(artifact.name, fallback)}{_artifact_extension(source, '.mp4')}"
            )
            video_entries.append((artifact, source, f"videos/{filename}"))
        elif artifact.kind in _EVIDENCE_KINDS or artifact.kind == "device_state":
            source = _resolve_artifact_path(artifact)
            if source is None:
                continue
            default_ext = ".log" if artifact.kind == "logcat" else ".jsonl"
            fallback = f"artifact_{artifact.id}"
            filename = (
                f"{_safe_filename(artifact.name, fallback)}_{artifact.id}"
                f"{_artifact_extension(source, default_ext)}"
            )
            step = (
                step_by_result_id.get(int(artifact.step_result_id))
                if artifact.step_result_id is not None
                else None
            )
            if step is not None:
                arcname = f"evidence/{step.step_index:03d}_{_safe_filename(step.step_id, 'step')}_{filename}"
                evidence_files.setdefault(step.id, []).append((source, arcname))
                evidence_map.setdefault(step.id, []).append(
                    _evidence_view(artifact, source, arcname)
                )
                if artifact.kind == "device_state":
                    # 节点级 device_state 切片（run 未拥有全量采集时才产生）也进入时间线，
                    # 让失败节点状态块 / junit 失败时刻快照与运行级样本走同一套聚合。
                    timeline_device_state_paths.append(source)
            else:
                folder = {
                    "logcat": "logs",
                    "network": "network",
                    "device_state": "device_state",
                }[artifact.kind]
                arcname = f"{folder}/{filename}"
                run_evidence_files.append((source, arcname))
                run_evidence.append(_evidence_view(artifact, source, arcname))
                if artifact.kind == "logcat":
                    timeline_logcat_paths.append(source)
                elif artifact.kind == "network":
                    timeline_network_paths.append(source)
                else:
                    timeline_device_state_paths.append(source)

    screenshot_map: dict[int, list[str]] = {}
    for artifact, _source, arcname in screenshot_entries:
        if artifact.step_result_id is not None:
            screenshot_map.setdefault(int(artifact.step_result_id), []).append(arcname)

    timeline = build_timeline(
        steps,
        timeline_logcat_paths,
        timeline_network_paths,
        run.started_at,
        run.ended_at,
        run_events,
        device_state_paths=timeline_device_state_paths,
    )
    timeline_steps = timeline["steps"]
    device_state_entries = [
        item for item in timeline["timeline"] if item.get("kind") == "device_state"
    ]
    metrics_points = report_query.metrics_points_from_artifacts(artifacts)
    metrics_summary = report_query.metrics_summary_from_artifacts(artifacts)
    environment = _environment_summary(device_state_entries, run, artifacts, metrics_summary)
    cards = _report_cards(run, summary, metrics_points, device_state_entries, environment)
    chart = _report_chart(run, steps, metrics_points, device_state_entries)
    network_transitions = (
        list(environment["network"]["transitions"])[:_NETWORK_TRANSITIONS_PREVIEW]
        if environment
        else []
    )

    steps_view: list[dict[str, Any]] = []
    device_state_map: dict[int, list[dict[str, Any]]] = {}
    for step, depth, sub_script_name, node_address in ordered_steps(steps):
        step_timeline = timeline_steps.get(int(step.id), {})
        step_logcat = step_timeline.get("logcat", [])
        step_network = step_timeline.get("network", [])
        step_device_state_raw = step_timeline.get("device_state", [])
        device_state_map[int(step.id)] = step_device_state_raw
        step_fps = report_query.app_fps_for_window(
            metrics_points, step.started_at, step.ended_at
        )
        step_device_states = _step_device_states(
            step_device_state_raw,
            failed=step.status in _FAILED_STATUSES,
            fps_override=step_fps,
        )
        node_events = [
            item
            for item in step_timeline.get("event", [])
            if str(item.get("event_type") or "") not in _HIDDEN_NODE_EVENTS
        ]
        screenshots = screenshot_map.get(step.id, [])
        evidence = evidence_map.get(step.id, [])
        error_text = _error_message(step.error)
        error_detail = _error_detail(step.error)
        if error_detail == error_text:
            error_detail = ""
        logcat_preview = [
            {**item, "ts_short": _clock_ms(item.get("ts"))}
            for item in step_logcat[-_STEP_LOG_PREVIEW_LINES:]
        ]
        network_preview = [
            {**item, "ts_short": _clock_ms(item.get("ts"))}
            for item in step_network[-_STEP_NETWORK_PREVIEW_RECORDS:]
        ]
        timing_raw = (
            step.output.get("timing") if isinstance(getattr(step, "output", None), dict) else None
        )
        before_wait_ms: int | None = None
        exec_ms: int | None = None
        after_wait_ms: int | None = None
        if isinstance(timing_raw, dict):
            before_value = as_number(timing_raw.get("before_wait_ms"))
            exec_value = as_number(timing_raw.get("exec_ms"))
            after_value = as_number(timing_raw.get("after_wait_ms"))
            if before_value is not None and exec_value is not None and after_value is not None:
                before_wait_ms = int(before_value)
                exec_ms = int(exec_value)
                after_wait_ms = int(after_value)
        steps_view.append(
            {
                "index": step.step_index,
                "row_no": len(steps_view) + 1,
                "depth": depth,
                "sub_script_name": sub_script_name,
                "step_id": step.step_id,
                "node_address": node_address,
                "name": step.step_name or step.step_id,
                "type": step.step_type,
                "status": step.status,
                "status_label": _STATUS_LABELS.get(step.status, step.status),
                "handled": bool(
                    isinstance(step.error, dict) and step.error.get("handled")
                ),
                "duration_ms": step.duration_ms,
                "duration_text": _duration_text(step.duration_ms),
                "time_window": _time_window(step.started_at, step.ended_at),
                "time_window_ms": (
                    f"{_clock_ms(step.started_at)} → {_clock_ms(step.ended_at)}"
                ),
                "has_timing": before_wait_ms is not None,
                "before_wait_ms": before_wait_ms,
                "exec_ms": exec_ms,
                "after_wait_ms": after_wait_ms,
                "attempts": step.attempts,
                "error": error_text,
                "error_detail": error_detail,
                "screenshots": screenshots,
                "screenshot_items": [
                    {"file": file, "label": _screenshot_caption(file)}
                    for file in screenshots
                ],
                "evidence": evidence,
                "timeline_logcat": logcat_preview,
                "timeline_logcat_count": len(step_logcat),
                "timeline_network": network_preview,
                "timeline_network_count": len(step_network),
                "timeline_events": [_node_event_view(item) for item in node_events[-50:]],
                "timeline_events_count": len(node_events),
                "device_states": step_device_states,
                "device_state_count": len(step_device_state_raw),
                "has_detail": bool(
                    step_logcat
                    or step_network
                    or node_events
                    or screenshots
                    or evidence
                    or step_device_state_raw
                    or bool(step.error)
                ),
            }
        )
    generated_at = now_iso()
    run_logcat_file = next(
        (item["file"] for item in run_evidence if item.get("kind") == "logcat"), None
    )
    run_network_file = next(
        (item["file"] for item in run_evidence if item.get("kind") == "network"), None
    )
    run_device_state_file = next(
        (item["file"] for item in run_evidence if item.get("kind") == "device_state"), None
    )
    network_http_meta = any(
        (item.get("method") or item.get("path") or item.get("status") is not None)
        for step in steps_view
        for item in step.get("timeline_network", [])
    )
    # 域名模式的解释只出现一次（之前每个有请求的节点都重复一遍）。
    network_domain_mode = (
        any(step["timeline_network_count"] for step in steps_view) and not network_http_meta
    )
    network_result_meta = any(
        item.get("result") not in (None, "") or item.get("duration_ms") is not None
        for per_step in timeline_steps.values()
        for item in per_step.get("network", [])
    )
    # 节点生命周期事件（step_started/finished 等）已由节点行表达，不再在“节点外记录”里重复。
    unassigned_entries = [
        item
        for item in timeline["unassigned"]
        if not (
            item.get("kind") == "event"
            and str(item.get("event_type") or "") in _HIDDEN_NODE_EVENTS
        )
    ]
    html = _ENV.get_template("report.html").render(
        run=_run_view(run),
        run_status_label=_STATUS_LABELS.get(run.status, run.status),
        run_duration_text=_duration_text(duration_ms),
        summary=summary,
        steps=steps_view,
        videos=[
            {"name": artifact.name or source.name, "file": arcname}
            for artifact, source, arcname in video_entries
        ],
        generated_at=generated_at,
        generated_at_local=_display_time(generated_at),
        include_video=bool(include_video),
        run_evidence=run_evidence,
        run_logcat_file=run_logcat_file,
        run_network_file=run_network_file,
        run_device_state_file=run_device_state_file,
        network_http_meta=network_http_meta,
        network_result_meta=network_result_meta,
        network_domain_mode=network_domain_mode,
        cards=cards,
        chart=chart,
        run_status_tone=_STATUS_TONES.get(run.status, "gray"),
        environment=environment,
        network_transitions=network_transitions,
        unassigned=[_unassigned_view(item) for item in unassigned_entries[:300]],
        unassigned_total=len(unassigned_entries),
    )
    junit = _junit_xml(run, steps, summary, evidence_map, device_state_map)
    steps_json = json.dumps(
        _steps_payload(
            run,
            steps,
            screenshot_map,
            evidence_map,
            timeline_steps,
            environment,
            metrics_summary=metrics_summary,
        ),
        ensure_ascii=False,
        indent=2,
    )

    report_id = f"rep_{uuid.uuid4().hex[:12]}"
    reports_dir = config.reports_dir()
    path = reports_dir / f"report_{run_id}_{report_id}.zip"
    try:
        with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("index.html", html)
            archive.writestr("junit.xml", junit)
            archive.writestr("steps.json", steps_json)
            for _artifact, source, arcname in screenshot_entries:
                archive.write(source, arcname=arcname)
            for _artifact, source, arcname in video_entries:
                archive.write(source, arcname=arcname)
            for entries in evidence_files.values():
                for source, arcname in entries:
                    archive.write(source, arcname=arcname)
            for source, arcname in run_evidence_files:
                archive.write(source, arcname=arcname)
        size = path.stat().st_size
    except OSError as exc:  # pragma: no cover - 磁盘异常
        path.unlink(missing_ok=True)
        raise ApiError("INTERNAL", "报告写入失败", {"error": str(exc)}) from exc

    max_mb = int(config.get("retention.report_max_mb") or 500)
    max_bytes = max_mb * 1024 * 1024
    if size > max_bytes:
        path.unlink(missing_ok=True)
        raise ApiError(
            "INVALID_ARGUMENT",
            f"报告超过 {max_mb} MB 上限",
            {"size": size, "max_bytes": max_bytes, "report_max_mb": max_mb},
        )

    # 同一 run 只保留一份离线导出：新报告落库后删除旧 Report 行与 zip 文件。
    with session_scope() as db:
        stale = list(db.scalars(select(Report).where(Report.run_id == run_id)))
        stale_paths = [Path(row.path) for row in stale if row.path]
        for row in stale:
            db.delete(row)
        db.add(
            Report(
                id=report_id,
                run_id=run_id,
                status="ready",
                path=str(path),
                size=size,
                summary=summary,
                created_at=generated_at,
            )
        )
    for stale_path in stale_paths:
        if stale_path != path:
            stale_path.unlink(missing_ok=True)
    logger.info("report built: run=%s id=%s size=%s path=%s", run_id, report_id, size, path)
    return {
        "report_id": report_id,
        "path": str(path),
        "size": size,
        "url": f"/api/reports/{report_id}/download",
        "summary": summary,
    }
