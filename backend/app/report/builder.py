"""运行报告生成（契约 §7.5 / §14.5）。

产物为 zip：`index.html`（汇总 + 步骤表 + 节点时间线/合并时间线）、`junit.xml`
（每 step 一个 testcase，整体一个 testsuite；节点证据写 `<system-out>`）、`steps.json`、
截图 / 视频、`evidence/`（失败节点的 logcat 与域名清单）、`logs/` + `network/`（运行级采集）。
视频默认排除（`retention.report_exclude_video` 由 API 层决定默认值）；
zip 超过 `retention.report_max_mb` 时删文件并抛 `ApiError("INVALID_ARGUMENT")`。
报告落 `config.reports_dir()`，并 insert `reports` 行。
"""

from __future__ import annotations

import json
import re
import uuid
import zipfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from xml.etree import ElementTree as ET

from jinja2 import Environment, FileSystemLoader, select_autoescape
from sqlalchemy import select

from .. import config
from ..db import session_scope
from ..errors import ApiError, not_found
from ..logs import logger
from ..models import Artifact, Report, Run, RunEvent, StepResult, now_iso
from .timeline import build_timeline

_TEMPLATE_DIR = Path(__file__).resolve().parent / "templates"
_ENV = Environment(
    loader=FileSystemLoader(str(_TEMPLATE_DIR)),
    autoescape=select_autoescape(default_for_string=True, default=True),
    trim_blocks=True,
    lstrip_blocks=True,
)

_UNSAFE_NAME_RE = re.compile(r"[^A-Za-z0-9\u4e00-\u9fff_.-]+")
_VIDEO_KINDS = {"video", "screenrecord"}
_EVIDENCE_KINDS = {"logcat", "network"}
_FAILED_STATUSES = {"failed", "error"}
_PREVIEW_LOG_LINES = 80
_PREVIEW_NETWORK_RECORDS = 50
# 节点路径分隔符：脚本内节点 id 不会含控制字符，用它拼接路径以区分不同脚本的同名节点。
_NODE_PATH_SEP = "\x00"
# 报告里每个节点默认只放末尾固定行数；完整文件仍在 zip 内。
_STEP_LOG_PREVIEW_LINES = 80
_STEP_NETWORK_PREVIEW_RECORDS = 50
# 报告展示：状态/事件中文文案；节点内不再重复渲染“节点生命周期”事件（列表行已表达）。
_STATUS_LABELS = {
    "queued": "排队中",
    "running": "运行中",
    "paused": "已暂停",
    "stopping": "停止中",
    "stopped": "已停止",
    "succeeded": "成功",
    "failed": "失败",
    "aborted": "已中止",
    "interrupted": "已中断",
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
_KIND_LABELS = {"logcat": "日志", "network": "域名", "event": "操作"}


# ================================================================ 小工具
def _safe_filename(name: str, fallback: str) -> str:
    cleaned = _UNSAFE_NAME_RE.sub("_", str(name or "").strip())[:80].strip("._")
    return cleaned or fallback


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
    return {
        "total_steps": len(steps),
        "passed_steps": count("passed"),
        "failed_steps": failed,
        "skipped_steps": count("skipped"),
        "error_steps": errors,
        "failed_total": failed + errors,
        "duration_ms": duration_ms,
    }


def _sub_script_meta(step: StepResult) -> dict[str, Any] | None:
    output = step.output if isinstance(step.output, dict) else {}
    meta = output.get("sub_script")
    if not isinstance(meta, dict):
        return None
    if not meta.get("parent_step_id"):
        return None
    return meta


def _parent_path(meta: dict[str, Any]) -> list[str]:
    raw = meta.get("parent_path")
    if not isinstance(raw, list):
        return []
    return [str(part) for part in raw if isinstance(part, str) and str(part)]


def _step_path(step: StepResult) -> str:
    """节点在本次运行里的完整路径（root 节点就是 step_id）。

    节点 id 只在单个脚本内唯一；不同脚本的同名节点必须靠路径区分，否则子节点会挂错父节点。
    """
    meta = _sub_script_meta(step)
    parts = _parent_path(meta) if meta is not None else []
    return _NODE_PATH_SEP.join([*parts, str(step.step_id)])


def _ordered_steps(steps: list[StepResult]) -> list[tuple[StepResult, int, str | None]]:
    """父节点在前，子脚本内部节点紧跟父节点；旧运行无路径元数据时按 depth 回退。"""
    by_parent: dict[str, list[StepResult]] = {}
    by_depth: dict[str, list[StepResult]] = {}
    roots: list[StepResult] = []
    for step in steps:
        meta = _sub_script_meta(step)
        if meta is None:
            roots.append(step)
            continue
        parent_id = str(meta["parent_step_id"])
        depth = int(meta.get("depth") or 1)
        parent_path = _parent_path(meta)
        if len(parent_path) == depth:
            key = _NODE_PATH_SEP.join(parent_path)
            by_parent.setdefault(key, []).append(step)
        else:
            by_depth.setdefault(f"{depth - 1}{_NODE_PATH_SEP}{parent_id}", []).append(step)
    ordered: list[tuple[StepResult, int, str | None]] = []
    seen: set[int] = set()

    def children_of(step: StepResult, depth: int) -> list[StepResult]:
        children = by_parent.get(_step_path(step))
        if children:
            return children
        return by_depth.get(f"{depth}{_NODE_PATH_SEP}{step.step_id}", [])

    def visit(step: StepResult, depth: int) -> None:
        if int(step.id) in seen:
            return
        seen.add(int(step.id))
        children = children_of(step, depth)
        # 第三个字段给 sub_script 容器行用：它调用的子脚本名只显示一次，
        # 子节点不再逐行重复同一个脚本名。
        target_script: str | None = None
        for child in children:
            child_meta = _sub_script_meta(child) or {}
            name = str(child_meta.get("script_name") or "")
            if name:
                target_script = name
                break
        ordered.append((step, depth, target_script))
        for child in children:
            visit(child, depth + 1)

    for step in roots:
        visit(step, 0)
    for step in steps:
        if int(step.id) not in seen:
            meta = _sub_script_meta(step) or {}
            visit(step, int(meta.get("depth") or 1))
    return ordered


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


def _evidence_view(artifact: Artifact, source: Path, arcname: str) -> dict[str, Any]:
    """把 logcat / 域名抓包转成报告里可预览、可下载的证据条目。"""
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
    else:
        preview, total = _read_network(source)
        entry["records"] = total
        entry["preview"] = [
            {**record, "ts_short": _clock_ms(record.get("ts"))} for record in preview
        ]
    return entry


# ================================================================ junit.xml
def _junit_xml(
    run: Run,
    steps: list[StepResult],
    summary: dict[str, Any],
    evidence_map: dict[int, list[dict[str, Any]]] | None = None,
) -> bytes:
    evidence_map = evidence_map or {}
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
        case = ET.SubElement(
            suite,
            "testcase",
            {
                "classname": step.step_type or "autotest",
                "name": step.step_name or step.step_id or f"step-{step.step_index}",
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
        if evidence:
            lines: list[str] = []
            for item in evidence:
                if item["kind"] == "logcat":
                    lines.append(f"--- logcat（共 {item.get('lines', 0)} 行，末尾预览）---")
                    lines.extend(str(line) for line in item.get("preview", []))
                else:
                    lines.append(f"--- network domains（共 {item.get('records', 0)} 条，末尾预览）---")
                    for record in item.get("preview", []):
                        lines.append(
                            f"{record.get('ts', '')} {record.get('host', '')}:"
                            f"{record.get('port', '')} {record.get('scheme', '')}".strip()
                        )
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
) -> list[dict[str, Any]]:
    timeline_map = timeline_map or {}
    payload: list[dict[str, Any]] = []
    for step in steps:
        payload.append(
            {
                "run_id": run.id,
                "step_id": step.step_id,
                "step_name": step.step_name,
                "step_type": step.step_type,
                "step_index": step.step_index,
                "status": step.status,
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
                },
            }
        )
    return payload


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

    step_by_result_id = {int(step.id): step for step in steps}
    screenshot_entries: list[tuple[Artifact, Path, str]] = []
    video_entries: list[tuple[Artifact, Path, str]] = []
    evidence_files: dict[int, list[tuple[Path, str]]] = {}
    evidence_map: dict[int, list[dict[str, Any]]] = {}
    run_evidence_files: list[tuple[Path, str]] = []
    run_evidence: list[dict[str, Any]] = []
    timeline_logcat_paths: list[Path] = []
    timeline_network_paths: list[Path] = []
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
        elif artifact.kind in _EVIDENCE_KINDS:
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
            else:
                folder = "logs" if artifact.kind == "logcat" else "network"
                arcname = f"{folder}/{filename}"
                run_evidence_files.append((source, arcname))
                run_evidence.append(_evidence_view(artifact, source, arcname))
                if artifact.kind == "logcat":
                    timeline_logcat_paths.append(source)
                else:
                    timeline_network_paths.append(source)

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
    )
    timeline_steps = timeline["steps"]

    steps_view: list[dict[str, Any]] = []
    for step, depth, sub_script_name in _ordered_steps(steps):
        step_timeline = timeline_steps.get(int(step.id), {})
        step_logcat = step_timeline.get("logcat", [])
        step_network = step_timeline.get("network", [])
        node_events = [
            item
            for item in step_timeline.get("event", [])
            if str(item.get("event_type") or "") not in _HIDDEN_NODE_EVENTS
        ]
        screenshots = screenshot_map.get(step.id, [])
        evidence = evidence_map.get(step.id, [])
        logcat_preview = [
            {**item, "ts_short": _clock_ms(item.get("ts"))}
            for item in step_logcat[-_STEP_LOG_PREVIEW_LINES:]
        ]
        network_preview = [
            {**item, "ts_short": _clock_ms(item.get("ts"))}
            for item in step_network[-_STEP_NETWORK_PREVIEW_RECORDS:]
        ]
        steps_view.append(
            {
                "index": step.step_index,
                "row_no": len(steps_view) + 1,
                "depth": depth,
                "sub_script_name": sub_script_name,
                "step_id": step.step_id,
                "name": step.step_name or step.step_id,
                "type": step.step_type,
                "status": step.status,
                "status_label": _STATUS_LABELS.get(step.status, step.status),
                "duration_ms": step.duration_ms,
                "duration_text": _duration_text(step.duration_ms),
                "time_window": _time_window(step.started_at, step.ended_at),
                "attempts": step.attempts,
                "error": _error_message(step.error),
                "screenshots": screenshots,
                "evidence": evidence,
                "timeline_logcat": logcat_preview,
                "timeline_logcat_count": len(step_logcat),
                "timeline_network": network_preview,
                "timeline_network_count": len(step_network),
                "timeline_events": [_node_event_view(item) for item in node_events[-50:]],
                "timeline_events_count": len(node_events),
                "has_detail": bool(
                    step_logcat or step_network or node_events or screenshots or evidence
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
    network_http_meta = any(
        (item.get("method") or item.get("path") or item.get("status") is not None)
        for step in steps_view
        for item in step.get("timeline_network", [])
    )
    # 域名模式的解释只出现一次（之前每个有请求的节点都重复一遍）。
    network_domain_mode = (
        any(step["timeline_network_count"] for step in steps_view) and not network_http_meta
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
        network_http_meta=network_http_meta,
        network_domain_mode=network_domain_mode,
        unassigned=[_unassigned_view(item) for item in unassigned_entries[:300]],
        unassigned_total=len(unassigned_entries),
    )
    junit = _junit_xml(run, steps, summary, evidence_map)
    steps_json = json.dumps(
        _steps_payload(run, steps, screenshot_map, evidence_map, timeline_steps),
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

    with session_scope() as db:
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
    logger.info("report built: run=%s id=%s size=%s path=%s", run_id, report_id, size, path)
    return {
        "report_id": report_id,
        "path": str(path),
        "size": size,
        "url": f"/api/reports/{report_id}/download",
        "summary": summary,
    }
