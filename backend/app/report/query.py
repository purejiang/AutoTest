"""运行报表查询层（v0.5.1，契约 §7.5.1）。

从已落盘的运行产物组装时间轴指标、区间、节点与时间窗证据；不依赖 `reports` 行，
不新增 DB 表。离线导出 `report/builder.py` 复用本模块的汇总函数，保证同一指标口径。

所有时间以 UTC 存储与比较，统一半开区间 `[start, end)`；`value=null` 是缺口，
`0` 是有效值；不插值、不跨缺口连线。进程内按产物签名 `(id, path, mtime_ns, size)`
缓存解析结果，避免每次点图重读整份日志。
"""

from __future__ import annotations

import json
import threading
from collections import OrderedDict
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from sqlalchemy import select

from .. import config
from ..db import session_scope
from ..errors import ApiError
from ..models import Artifact, Run, RunEvent, StepResult, now_iso
from ..run_status import TERMINAL_RUN_STATUSES
from . import timeline

MAX_SERIES_POINTS = 600
DEFAULT_BUCKETS = 400
MAX_PAGE_LIMIT = 1000
CACHE_SIZE = 16
GAP_MULTIPLIER = 2.5
CONTEXT_WINDOW_S = 1.5
NETWORK_DENSITY_BUCKETS = 40
LAYERS_ALL = (
    "metrics",
    "steps",
    "device_state",
    "network",
    "screenshots",
    "events",
    "logcat",
)

_CACHE: OrderedDict[int, dict[str, Any]] = OrderedDict()
_CACHE_LOCK = threading.RLock()


# ================================================================ 时间工具
def parse_iso(value: Any) -> datetime | None:
    if not value or not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed.astimezone(UTC)


def iso_ms(value: datetime | str | None) -> str | None:
    dt = parse_iso(value) if isinstance(value, str) else value
    if dt is None:
        return None
    return dt.astimezone(UTC).isoformat(timespec="milliseconds")


def in_window(at: float | None, start: float, end: float) -> bool:
    """半开区间 [start, end)：边界记录只落一边。"""
    return at is not None and start <= float(at) < end


def _entry_at(entry: dict[str, Any]) -> float | None:
    at = entry.get("at")
    if isinstance(at, int | float) and not isinstance(at, bool):
        return float(at)
    parsed = parse_iso(entry.get("ts"))
    return parsed.timestamp() if parsed is not None else None


def _clamp_int(value: Any, default: int, low: int, high: int) -> int:
    try:
        number = int(value)
    except (TypeError, ValueError):
        return default
    return max(low, min(high, number))


# ================================================================ 产物读取 / 缓存
def _artifact_field(artifact: Any, key: str, default: Any = None) -> Any:
    if isinstance(artifact, dict):
        return artifact.get(key, default)
    return getattr(artifact, key, default)


def _is_run_level_strict(artifact: Any) -> bool:
    if _artifact_field(artifact, "step_result_id", None) is not None:
        return False
    meta = _artifact_field(artifact, "meta", {}) or {}
    return not (isinstance(meta, dict) and meta.get("reason") == "step_failure")


def _latest_artifact(artifacts: list[Any], kind: str) -> Any | None:
    for artifact in sorted(artifacts, key=lambda row: int(_artifact_field(row, "id", 0) or 0), reverse=True):
        if _artifact_field(artifact, "kind", "") == kind and _is_run_level_strict(artifact):
            return artifact
    return None


def _artifact_path(artifact: Any) -> Path | None:
    raw = _artifact_field(artifact, "path", None)
    if not raw:
        return None
    path = Path(str(raw))
    try:
        return path if path.is_file() else None
    except OSError:
        return None


def _signature(artifacts: list[Any], events: list[Any], steps: list[Any]) -> tuple:
    items = []
    for artifact in artifacts:
        path = _artifact_field(artifact, "path", None)
        mtime_ns = 0
        if path:
            try:
                mtime_ns = Path(str(path)).stat().st_mtime_ns
            except OSError:
                pass
        items.append(
            (
                _artifact_field(artifact, "id"),
                str(path or ""),
                mtime_ns,
                int(_artifact_field(artifact, "size", 0) or 0),
            )
        )
    steps_sig = tuple(
        (
            _artifact_field(s, "id"),
            _artifact_field(s, "status"),
            _artifact_field(s, "started_at"),
            _artifact_field(s, "ended_at"),
        )
        for s in steps
    )
    return (tuple(items), len(events), steps_sig)


def invalidate(run_id: int | None = None) -> None:
    """清理缓存（run 删除/产物清理后按 run_id 失效；None 清空）。"""
    with _CACHE_LOCK:
        if run_id is None:
            _CACHE.clear()
        else:
            _CACHE.pop(int(run_id), None)


def _read_metrics(path: Path) -> list[dict[str, Any]]:
    points: list[dict[str, Any]] = []
    try:
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return points
    for line in lines:
        try:
            record = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(record, dict):
            continue
        parsed = parse_iso(record.get("ts"))
        if parsed is None:
            continue
        value = record.get("value")
        if isinstance(value, bool) or not isinstance(value, int | float):
            value = None
        elif isinstance(value, float):
            value = round(value, 3)
        points.append(
            {
                "ts": iso_ms(parsed),
                "at": parsed.timestamp(),
                "metric": str(record.get("metric") or ""),
                "value": value,
                "unit": str(record.get("unit") or ""),
                "source": str(record.get("source") or ""),
                "dims": record.get("dims") if isinstance(record.get("dims"), dict) else {},
                "reason": record.get("reason"),
            }
        )
    points.sort(key=lambda point: (point["at"], point["metric"]))
    return points


def _read_logcat_with_index(path: Path, index_path: Path | None) -> tuple[list[dict[str, Any]], str]:
    """读取日志；有伴随索引按 received_at 归窗，续行跟随首行；无索引返回整份。"""
    try:
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return [], "none"
    received: dict[int, str] = {}
    if index_path is not None:
        try:
            for raw in index_path.read_text(encoding="utf-8", errors="replace").splitlines():
                entry = json.loads(raw)
                if isinstance(entry, dict) and isinstance(entry.get("line"), int):
                    stamp = iso_ms(entry.get("received_at"))
                    if stamp:
                        received[entry["line"]] = stamp
        except (OSError, json.JSONDecodeError):
            received = {}
    if not received:
        # 旧运行/无索引：整份提供，不按时区假设硬切；原文时间仅用于展示。
        entries: list[dict[str, Any]] = []
        for line_no, line in enumerate(lines):
            if not line.strip() or line.startswith("--------- beginning of"):
                continue
            match = timeline._LOGCAT_TS.match(line)
            if match is None and entries and (line.startswith((" ", "\t")) or entries[-1]["level"]):
                entries[-1]["raw"] = f"{entries[-1]['raw']}\n{line}"
                entries[-1]["text"] = f"{entries[-1]['text']}\n{line}"
                continue
            level, tag, message = timeline._logcat_body(match.group(7) if match else line)
            entries.append(
                {
                    "ts": None,
                    "at": None,
                    "raw": line,
                    "text": message or line,
                    "level": level,
                    "tag": tag,
                    "line": line_no,
                }
            )
        return entries, "full"
    entries = []
    for line_no, line in enumerate(lines):
        if not line.strip() or line.startswith("--------- beginning of"):
            continue
        stamp = received.get(line_no)
        if stamp is None:
            if entries and (line.startswith((" ", "\t")) or entries[-1]["kind"] == "logcat"):
                entries[-1]["raw"] = f"{entries[-1]['raw']}\n{line}"
                entries[-1]["text"] = f"{entries[-1]['text']}\n{line}"
            continue
        parsed = parse_iso(stamp)
        match = timeline._LOGCAT_TS.match(line)
        level, tag, message = timeline._logcat_body(match.group(7) if match else line)
        entries.append(
            {
                "ts": stamp,
                "at": parsed.timestamp() if parsed else None,
                "raw": line,
                "text": message or line,
                "level": level,
                "tag": tag,
                "line": line_no,
                "kind": "logcat",
            }
        )
    return entries, "indexed"


def _load_run_data(
    run: Run,
    artifacts: list[Any],
    steps: list[Any],
    events: list[Any],
) -> dict[str, Any]:
    signature = _signature(artifacts, events, steps)
    with _CACHE_LOCK:
        cached = _CACHE.get(int(run.id))
        if cached is not None and cached["signature"] == signature:
            _CACHE.move_to_end(int(run.id))
            return cached["data"]

    metrics_artifact = _latest_artifact(artifacts, "metrics")
    metrics_points = _read_metrics(_artifact_path(metrics_artifact)) if metrics_artifact else []
    ds_artifact = _latest_artifact(artifacts, "device_state")
    device_states = timeline.read_device_state(_artifact_path(ds_artifact)) if ds_artifact else []
    # 节点失败时运行未拥有全量采集的切片也参与设备快照/变化
    for artifact in artifacts:
        if _artifact_field(artifact, "kind", "") == "device_state" and artifact is not ds_artifact:
            path = _artifact_path(artifact)
            if path is not None:
                device_states.extend(timeline.read_device_state(path))
    device_states.sort(key=lambda item: (float(item.get("at") or 0.0), str(item.get("ts") or "")))

    net_artifact = _latest_artifact(artifacts, "network")
    network_entries = timeline.read_network(_artifact_path(net_artifact)) if net_artifact else []

    logcat_artifact = _latest_artifact(artifacts, "logcat")
    logcat_entries: list[dict[str, Any]] = []
    logcat_coverage = "none"
    if logcat_artifact:
        log_path = _artifact_path(logcat_artifact)
        meta = _artifact_field(logcat_artifact, "meta", {}) or {}
        idx = meta.get("index_path") if isinstance(meta, dict) else None
        idx_path = Path(str(idx)) if idx else None
        if idx_path is not None and not idx_path.is_file():
            idx_path = None
        if log_path is not None:
            logcat_entries, logcat_coverage = _read_logcat_with_index(log_path, idx_path)

    screenshots = _load_screenshots(artifacts)
    steps_view = _load_steps(steps)
    events_view = timeline.read_events(events)

    summary_event = next(
        (
            item
            for item in reversed(events)
            if getattr(item, "type", None) == "capture_summary"
        ),
        None,
    )
    capture_summary = (
        (getattr(summary_event, "payload", None) or {}) if summary_event is not None else {}
    )
    data = {
        "metrics_artifact": metrics_artifact,
        "metrics_points": metrics_points,
        "device_state_artifact": ds_artifact,
        "device_states": device_states,
        "network_artifact": net_artifact,
        "network_entries": network_entries,
        "logcat_artifact": logcat_artifact,
        "logcat_entries": logcat_entries,
        "logcat_coverage": logcat_coverage,
        "screenshots": screenshots,
        "steps": steps_view,
        "events": events_view,
        "capture_summary": capture_summary,
        "artifacts": artifacts,
    }
    with _CACHE_LOCK:
        _CACHE[int(run.id)] = {"signature": signature, "data": data}
        _CACHE.move_to_end(int(run.id))
        while len(_CACHE) > CACHE_SIZE:
            _CACHE.popitem(last=False)
    return data


def load_run_rows(run_id: int) -> tuple[Run, list[Any], list[Any], list[Any]]:
    with session_scope() as db:
        run = db.get(Run, int(run_id))
        if run is None:
            raise ApiError("NOT_FOUND", "run not found", {"run_id": int(run_id)})
        artifacts = list(
            db.scalars(select(Artifact).where(Artifact.run_id == int(run_id)).order_by(Artifact.id))
        )
        steps = list(
            db.scalars(
                select(StepResult)
                .where(StepResult.run_id == int(run_id))
                .order_by(StepResult.step_index, StepResult.id)
            )
        )
        events = list(
            db.scalars(select(RunEvent).where(RunEvent.run_id == int(run_id)).order_by(RunEvent.seq))
        )
    return run, artifacts, steps, events


# ================================================================ 指标序列 / 缺口
def _dim_change(prev: dict[str, Any], cur: dict[str, Any], metric: str) -> str | None:
    if metric == "app_fps":
        prev_pkg = prev["dims"].get("package")
        cur_pkg = cur["dims"].get("package")
        if prev_pkg and cur_pkg and prev_pkg != cur_pkg:
            return "app_changed"
    elif metric == "mirror_fps":
        prev_id = prev["dims"].get("session_id")
        cur_id = cur["dims"].get("session_id")
        if prev_id and cur_id and prev_id != cur_id:
            return "session_changed"
    return None


def build_series(
    points: list[dict[str, Any]],
    metric: str,
    *,
    interval_s: float | None,
    buckets: int | None = None,
) -> dict[str, Any]:
    """把指标点切成连续段、收集缺口并按桶降采样（min/max 保尖峰，不跨缺口连线）。"""
    relevant = [p for p in points if p["metric"] == metric]
    unit = next((p["unit"] for p in relevant if p["unit"]), "fps")
    segments: list[list[dict[str, Any]]] = []
    gaps: list[dict[str, Any]] = []
    current: list[dict[str, Any]] = []
    open_gap: dict[str, Any] | None = None
    threshold = (
        max(GAP_MULTIPLIER * float(interval_s), float(interval_s) + 1.0)
        if interval_s and interval_s > 0
        else None
    )
    for point in relevant:
        if point["value"] is None:
            reason = str(point.get("reason") or "missing")
            if current:
                segments.append(current)
                gap = {
                    "start": current[-1]["ts"],
                    "end": point["ts"],
                    "reason": reason,
                }
                gaps.append(gap)
                current = []
                open_gap = gap
            # 合并连续且同 reason 的 null 缺口点（遇到有效点即关闭 open_gap，绝不跨有效段合并）
            if open_gap is not None and open_gap["reason"] == reason:
                open_gap["end"] = point["ts"]
            else:
                gap = {"start": point["ts"], "end": point["ts"], "reason": reason}
                gaps.append(gap)
                open_gap = gap
            continue
        open_gap = None
        if current:
            prev = current[-1]
            reason = _dim_change(prev, point, metric)
            if reason is None and threshold is not None and point["at"] - prev["at"] > threshold:
                reason = "gap"
            if reason is not None:
                segments.append(current)
                gaps.append(
                    {"start": prev["ts"], "end": point["ts"], "reason": reason}
                )
                current = []
        current.append(point)
    if current:
        segments.append(current)

    bucket_count = _clamp_int(buckets, DEFAULT_BUCKETS, 2, 2000) if buckets else DEFAULT_BUCKETS
    downsampled = False
    out_points: list[dict[str, Any]] = []
    for segment in segments:
        if len(segment) <= bucket_count * 2:
            out_points.extend(segment)
            continue
        downsampled = True
        out_points.extend(_downsample_segment(segment, bucket_count))
    out_points.sort(key=lambda point: point["at"])
    return {
        "metric": metric,
        "unit": unit,
        "downsampled": downsampled,
        "points": [_public_point(point) for point in out_points],
        "gaps": gaps,
    }


def _public_point(point: dict[str, Any]) -> dict[str, Any]:
    return {
        "ts": point["ts"],
        "value": point["value"],
        "dims": dict(point.get("dims") or {}),
    }


def _downsample_segment(segment: list[dict[str, Any]], bucket_count: int) -> list[dict[str, Any]]:
    t0, t1 = segment[0]["at"], segment[-1]["at"]
    span = max(0.001, t1 - t0)
    width = span / bucket_count
    chosen: dict[tuple[int, str], dict[str, Any]] = {}
    for point in segment:
        bucket = min(bucket_count - 1, int((point["at"] - t0) / width))
        for key in ("min", "max"):
            tag = (bucket, key)
            existing = chosen.get(tag)
            if existing is None:
                chosen[tag] = point
            elif key == "min" and point["value"] < existing["value"]:
                chosen[tag] = point
            elif key == "max" and point["value"] > existing["value"]:
                chosen[tag] = point
    return sorted(chosen.values(), key=lambda point: point["at"])


# ================================================================ 导出复用汇总
def metrics_points_from_artifacts(artifacts: list[Any]) -> list[dict[str, Any]]:
    """读取运行级 metrics JSONL 的原始指标点（无产物返回 []）。"""
    artifact = _latest_artifact(artifacts, "metrics")
    if artifact is None:
        return []
    path = _artifact_path(artifact)
    return _read_metrics(path) if path is not None else []


def metrics_summary_from_artifacts(artifacts: list[Any]) -> dict[str, Any] | None:
    """供离线导出与报表共用的指标摘要；无 metrics 产物返回 None（旧运行回退）。"""
    artifact = _latest_artifact(artifacts, "metrics")
    if artifact is None:
        return None
    points = metrics_points_from_artifacts(artifacts)
    summary: dict[str, Any] = {}
    for metric in ("app_fps", "mirror_fps"):
        values = [
            float(p["value"])
            for p in points
            if p["metric"] == metric and p["value"] is not None
        ]
        summary[metric] = (
            {
                "samples": len(values),
                "min": min(values),
                "max": max(values),
                "avg": round(sum(values) / len(values), 1),
                "fps": values[-1],
                "fps_avg": round(sum(values) / len(values), 1),
                "interval_s": (
                    (_artifact_field(artifact, "meta", {}) or {}).get(
                        "app_fps_interval_s" if metric == "app_fps" else "mirror_fps_interval_s"
                    )
                ),
            }
            if values
            else None
        )
    janky = [
        float(p["value"])
        for p in points
        if p["metric"] == "app_janky_pct" and p["value"] is not None
    ]
    summary["app_janky_pct"] = janky[-1] if janky else None
    return summary


def app_fps_for_window(
    points: list[dict[str, Any]], start: str | None, end: str | None
) -> float | None:
    """节点窗口内最近一个有效 app_fps（用于导出报告节点表格帧率列）。"""
    start_dt, end_dt = parse_iso(start), parse_iso(end)
    candidates = [
        p
        for p in points
        if p["metric"] == "app_fps" and p["value"] is not None
        and (start_dt is None or p["at"] >= start_dt.timestamp())
        and (end_dt is None or p["at"] < end_dt.timestamp())
    ]
    return float(candidates[-1]["value"]) if candidates else None


# ================================================================ 节点 / 证据
def _load_screenshots(artifacts: list[Any]) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for artifact in artifacts:
        if _artifact_field(artifact, "kind", "") != "screenshot":
            continue
        meta = _artifact_field(artifact, "meta", {}) or {}
        captured = meta.get("captured_at") if isinstance(meta, dict) else None
        approx = False
        if not captured:
            captured = _artifact_field(artifact, "created_at", None)
            approx = True
        parsed = parse_iso(captured)
        if parsed is None:
            continue
        items.append(
            {
                "artifact_id": _artifact_field(artifact, "id"),
                "ts": iso_ms(parsed),
                "at": parsed.timestamp(),
                "approx": approx,
                "step_result_id": _artifact_field(artifact, "step_result_id", None),
                "step_id": meta.get("step_id") if isinstance(meta, dict) else None,
                "node_address": meta.get("node_address") if isinstance(meta, dict) else None,
                "name": _artifact_field(artifact, "name", ""),
                "url": config.artifact_url(str(_artifact_field(artifact, "path") or "")),
            }
        )
    items.sort(key=lambda item: (item["at"], int(item["artifact_id"] or 0)))
    return items


def _non_negative_int(value: Any) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return max(0, int(value))


def _step_timing(step: Any) -> dict[str, Any] | None:
    """从 step_results.output.timing 读取分段计时；缺失/字段不全/非法返回 None（旧运行降级）。"""
    output = _artifact_field(step, "output", None)
    raw = output.get("timing") if isinstance(output, dict) else None
    if not isinstance(raw, dict):
        return None
    before = _non_negative_int(raw.get("before_wait_ms"))
    exec_ms = _non_negative_int(raw.get("exec_ms"))
    after = _non_negative_int(raw.get("after_wait_ms"))
    exec_end = raw.get("exec_ended_at")
    if (
        before is None
        or exec_ms is None
        or after is None
        or not isinstance(exec_end, str)
        or parse_iso(exec_end) is None
    ):
        return None
    return {
        "before_wait_ms": before,
        "exec_ms": exec_ms,
        "after_wait_ms": after,
        "exec_ended_at": iso_ms(exec_end),
    }


def _load_steps(steps: list[Any]) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for step in steps:
        started, ended = parse_iso(_artifact_field(step, "started_at", None)), parse_iso(
            _artifact_field(step, "ended_at", None)
        )
        items.append(
            {
                "step_result_id": _artifact_field(step, "id"),
                "step_id": _artifact_field(step, "step_id"),
                "name": _artifact_field(step, "step_name", "") or _artifact_field(step, "step_id"),
                "type": _artifact_field(step, "step_type", ""),
                "status": _artifact_field(step, "status", ""),
                "node_address": _artifact_field(step, "node_address", ""),
                "started_at": iso_ms(started),
                "ended_at": iso_ms(ended),
                "started_ts": started.timestamp() if started else None,
                "ended_ts": ended.timestamp() if ended else None,
                "duration_ms": _artifact_field(step, "duration_ms", 0),
                "timing": _step_timing(step),
                "error": _artifact_field(step, "error", None),
            }
        )
    return items


def _device_snapshot(
    entries: list[dict[str, Any]], start_ts: float, end_ts: float
) -> dict[str, Any]:
    if not entries:
        return {"snapshot": None, "changes": []}
    before = [item for item in entries if (item.get("at") or 0) <= start_ts + 0.0005]
    baseline = max(before, key=lambda item: float(item.get("at") or 0)) if before else entries[0]
    device = next(
        (item.get("device") for item in reversed(entries) if isinstance(item.get("device"), dict)),
        None,
    )
    base_at = float(baseline.get("at") or 0)
    baseline_in_window = start_ts <= base_at < end_ts
    snapshot = {
        "ts": baseline.get("ts"),
        "sample_ts": baseline.get("ts"),
        "age_ms": max(0, int((start_ts - base_at) * 1000)),
        "in_window": baseline_in_window,
        "device": device,
        "app": baseline.get("app"),
        "network": baseline.get("network"),
        "battery": baseline.get("battery"),
        "storage": baseline.get("storage"),
        "trigger": baseline.get("trigger"),
    }
    changes = _dedup_changes(
        [item for item in entries if in_window(float(item.get("at")), start_ts, end_ts)],
        limit=50,
    )
    return {"snapshot": snapshot, "changes": changes}


def _change_key(item: dict[str, Any]) -> tuple:
    return (
        str(item.get("trigger") or ""),
        json.dumps(item.get("storage"), sort_keys=True, ensure_ascii=False),
        json.dumps(item.get("network"), sort_keys=True, ensure_ascii=False),
        json.dumps(item.get("battery"), sort_keys=True, ensure_ascii=False),
        json.dumps(item.get("app"), sort_keys=True, ensure_ascii=False),
    )


def _dedup_changes(entries: list[dict[str, Any]], *, limit: int = 50) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    prev_key: tuple | None = None
    for item in entries:
        key = _change_key(item)
        if prev_key is not None and key == prev_key and item is not entries[-1]:
            continue
        out.append(
            {
                "ts": item.get("ts"),
                "at": item.get("at"),
                "trigger": item.get("trigger"),
                "storage": item.get("storage"),
                "network": item.get("network"),
                "battery": item.get("battery"),
                "app": item.get("app"),
                "text": item.get("text") or timeline.device_state_text(item.get("raw") or {}),
            }
        )
        prev_key = key
        if len(out) >= limit:
            break
    return out


def _paginate(items: list[dict[str, Any]], limit: int, cursor: Any, *, q: str = "") -> dict[str, Any]:
    offset = _clamp_int(cursor, 0, 0, max(0, len(items)))
    needle = str(q or "").lower()
    decorated = [
        {**item, "match": bool(needle and needle in str(item.get("raw") or item.get("text") or "").lower())}
        for item in items
    ]
    page = decorated[offset : offset + limit]
    return {
        "items": page,
        "total": len(decorated),
        "next_cursor": str(offset + limit) if offset + limit < len(decorated) else None,
        "q": needle or None,
    }


def _network_switches(entries: list[dict[str, Any]]) -> list[dict[str, Any]]:
    switches: list[dict[str, Any]] = []
    prev: str | None = None
    for item in entries:
        net = item.get("network")
        raw = str(net.get("type") or "").strip().lower() if isinstance(net, dict) else ""
        if not raw or raw == "unknown":
            continue
        if prev is not None and raw != prev:
            switches.append({"ts": item.get("ts"), "from": prev, "to": raw})
        prev = raw
    return switches


def _network_density(entries: list[dict[str, Any]], start_ts: float, end_ts: float) -> list[dict[str, Any]]:
    span = end_ts - start_ts
    count = NETWORK_DENSITY_BUCKETS if span > 0 else 1
    width = span / count if span > 0 else 1.0
    buckets = [0] * count
    for item in entries:
        at = _entry_at(item)
        if not in_window(at, start_ts, end_ts):
            continue
        idx = min(count - 1, max(0, int((float(at) - start_ts) / width)))
        buckets[idx] += 1
    return [
        {
            "start": iso_ms(datetime.fromtimestamp(start_ts + idx * width, tz=UTC)),
            "end": iso_ms(
                datetime.fromtimestamp(start_ts + (idx + 1) * width, tz=UTC)
                if idx + 1 < count
                else datetime.fromtimestamp(end_ts, tz=UTC)
            ),
            "count": value,
        }
        for idx, value in enumerate(buckets)
        if value > 0
    ]


# ================================================================ 覆盖状态
def _coverage_for(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    times = sorted(at for item in items if (at := _entry_at(item)) is not None)
    if not times:
        return []
    return [
        {
            "start": iso_ms(datetime.fromtimestamp(times[0], tz=UTC)),
            "end": iso_ms(datetime.fromtimestamp(times[-1], tz=UTC)),
        }
    ]


def _layer_status(
    data: dict[str, Any],
    *,
    channel: str,
    metric: str | None = None,
    interval_s: float | None = None,
    window_items: list[dict[str, Any]] | None = None,
    all_items: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    summary = data.get("capture_summary") or {}
    channels = summary.get("channels") if isinstance(summary.get("channels"), dict) else {}
    info = channels.get(channel) if isinstance(channels, dict) else None
    error = (info or {}).get("error") if isinstance(info, dict) else None
    window_items = window_items or []
    all_items = all_items or []

    def status(state: str, reason: str | None = None) -> dict[str, Any]:
        return {
            "state": state,
            "reason": reason,
            "coverage": _coverage_for(window_items),
        }

    if error:
        return status("failed", str(error))
    if window_items:
        return status("available")
    if all_items:
        return status("empty")
    if metric:
        points = data["metrics_points"]
        reasons = {
            str(p.get("reason"))
            for p in points
            if p["metric"] == metric and p["value"] is None and p.get("reason")
        }
        if "unsupported" in reasons and metric == "app_fps":
            return status("unsupported", "unsupported")
        if reasons:
            if "sample_failed" in reasons:
                return status("failed", "sample_failed")
            return status("empty", sorted(reasons)[0])
        if data.get("metrics_artifact") is not None:
            return status("empty")
        if info is not None and (info.get("started") or info.get("artifact_id")):
            return status("empty")
        return status("not_enabled")
    if info is not None and (info.get("started") or info.get("artifact_id")):
        return status("empty")
    if info is not None and info.get("enabled") is False:
        return status("not_enabled")
    return status("not_enabled")


# ================================================================ 主查询
def query_timeline(
    run_id: int,
    *,
    from_ts: str | None = None,
    to_ts: str | None = None,
    layers: str | None = None,
    buckets: int | None = None,
    logcat_limit: int = 200,
    logcat_cursor: str | None = None,
    logcat_q: str | None = None,
    network_limit: int = 200,
    network_cursor: str | None = None,
    network_host: str | None = None,
    network_result: str | None = None,
    kind: str | None = None,
) -> dict[str, Any]:
    """组装契约 §7.5.1 的 `GET /api/runs/{run_id}/timeline` 响应。"""
    run, artifacts, steps, events = load_run_rows(run_id)
    if str(run.status) not in TERMINAL_RUN_STATUSES:
        raise ApiError("CONFLICT", "run is not finished", {"run_id": int(run_id), "status": run.status})
    data = _load_run_data(run, artifacts, steps, events)

    start_dt = parse_iso(run.started_at) or parse_iso(run.created_at) or datetime.now(UTC)
    end_dt = parse_iso(run.ended_at) or datetime.now(UTC)
    if end_dt < start_dt:
        end_dt = start_dt
    req_start = parse_iso(from_ts)
    req_end = parse_iso(to_ts)
    clipped = False
    sel_start = req_start or start_dt
    sel_end = req_end or end_dt
    if sel_start < start_dt:
        sel_start, clipped = start_dt, True
    if sel_end > end_dt:
        sel_end, clipped = end_dt, True
    if sel_end <= sel_start:
        raise ApiError("INVALID_ARGUMENT", "invalid time range", {"from": from_ts, "to": to_ts})
    start_ts, end_ts = sel_start.timestamp(), sel_end.timestamp()

    selected_layers = (
        {item.strip() for item in layers.split(",") if item.strip()}
        if layers
        else set(LAYERS_ALL) - {"logcat"}
    )
    def want(name: str) -> bool:
        return name in selected_layers

    metrics_points = data["metrics_points"]
    window_points = [p for p in metrics_points if in_window(p["at"], start_ts, end_ts)]
    app_interval = (
        (_artifact_field(data["metrics_artifact"], "meta", {}) or {}).get("app_fps_interval_s")
        if data["metrics_artifact"]
        else None
    )
    mirror_interval = (
        (_artifact_field(data["metrics_artifact"], "meta", {}) or {}).get("mirror_fps_interval_s")
        if data["metrics_artifact"]
        else None
    )
    series: dict[str, Any] = {}
    # 旧运行无 metrics 时，device_state 的 app.fps 可作为 10s 粒度兜底曲线。
    legacy_fallback_points: list[dict[str, Any]] = []
    for item in data["device_states"]:
        app = item.get("app") if isinstance(item.get("app"), dict) else {}
        fps = app.get("fps")
        if fps is None:
            continue
        legacy_fallback_points.append(
            {
                "ts": item["ts"],
                "at": float(item["at"]),
                "metric": "app_fps",
                "value": float(fps),
                "unit": "fps",
                "source": "device_state",
                "dims": {"package": app.get("package")},
                "reason": None,
            }
        )
    fallback_app_points: list[dict[str, Any]] = []
    if want("metrics"):
        series["app_fps"] = build_series(
            window_points, "app_fps", interval_s=app_interval, buckets=buckets
        )
        series["mirror_fps"] = build_series(
            window_points, "mirror_fps", interval_s=mirror_interval, buckets=buckets
        )
        if not any(p["metric"] == "app_fps" for p in window_points):
            fallback_app_points = [
                p for p in legacy_fallback_points if in_window(p["at"], start_ts, end_ts)
            ]
            if fallback_app_points:
                series["app_fps"] = build_series(
                    fallback_app_points, "app_fps", interval_s=10, buckets=buckets
                )

    window_ds = [item for item in data["device_states"] if in_window(_entry_at(item), start_ts, end_ts)]
    window_net = [item for item in data["network_entries"] if in_window(_entry_at(item), start_ts, end_ts)]
    window_shots = [item for item in data["screenshots"] if in_window(item["at"], start_ts, end_ts)]
    window_events = [
        item for item in data["events"] if in_window(item.get("at"), start_ts, end_ts)
    ]
    def _step_window_start_ts(item: dict[str, Any]) -> float | None:
        if item["started_ts"] is None:
            return None
        before_ms = (item.get("timing") or {}).get("before_wait_ms") or 0
        return item["started_ts"] - before_ms / 1000.0

    window_steps = [
        item
        for item in data["steps"]
        if _step_window_start_ts(item) is not None
        and _step_window_start_ts(item) < end_ts
        and (item["ended_ts"] is None or item["ended_ts"] > start_ts)
    ]
    indexed_logcat = data["logcat_coverage"] != "full"
    window_logcat = (
        [
            item
            for item in data["logcat_entries"]
            if in_window(item.get("at"), start_ts, end_ts)
        ]
        if indexed_logcat
        else data["logcat_entries"]
    )

    layer_status = {
        "app_fps": _layer_status(
            data,
            channel="metrics",
            metric="app_fps",
            window_items=fallback_app_points
            or [p for p in window_points if p["metric"] == "app_fps" and p["value"] is not None],
            all_items=legacy_fallback_points
            or [p for p in metrics_points if p["metric"] == "app_fps" and p["value"] is not None],
        ),
        "mirror_fps": _layer_status(
            data,
            channel="metrics",
            metric="mirror_fps",
            window_items=[p for p in window_points if p["metric"] == "mirror_fps" and p["value"] is not None],
            all_items=[p for p in metrics_points if p["metric"] == "mirror_fps" and p["value"] is not None],
        ),
        "device_state": _layer_status(
            data,
            channel="device_state",
            window_items=window_ds,
            all_items=data["device_states"],
        ),
        "network": _layer_status(
            data,
            channel="network",
            window_items=window_net,
            all_items=data["network_entries"],
        ),
        "logcat": _layer_status(
            data,
            channel="logcat",
            window_items=window_logcat,
            all_items=data["logcat_entries"],
        ),
        "screenshots": _layer_status(
            data,
            channel="screenshots",
            window_items=window_shots,
            all_items=data["screenshots"],
        ),
        "events": _layer_status(
            data,
            channel="events",
            window_items=window_events,
            all_items=data["events"],
        ),
    }

    if fallback_app_points and layer_status["app_fps"]["state"] == "available":
        layer_status["app_fps"]["reason"] = "fallback_device_state"
    tracks = _build_tracks(window_ds, selected_layers)
    failures = [
        {
            "ts": item["ended_at"] or item["started_at"],
            "at": item["ended_ts"] if item["ended_at"] else item["started_ts"],
            "step_result_id": item["step_result_id"],
            "step_id": item["step_id"],
            "name": item["name"],
        }
        for item in window_steps
        if item["status"] in ("failed", "error") and (item["ended_at"] or item["started_at"])
    ]
    nodes = {
        "failures": [_public_node(item) for item in failures],
        "screenshots": [_public_node(item) for item in window_shots],
        "network_switches": _network_switches(window_ds),
        "network_density": _network_density(window_net, start_ts, end_ts),
    }

    # 证据按选中窗口过滤
    net_filtered = window_net
    if network_host:
        needle = str(network_host).lower()
        net_filtered = [item for item in net_filtered if needle in str(item.get("host") or "").lower()]
    if network_result:
        needle = str(network_result).lower()
        net_filtered = [
            item for item in net_filtered if needle in str(item.get("result") or "").lower()
        ]
    net_page = _paginate(net_filtered, _clamp_int(network_limit, 200, 1, MAX_PAGE_LIMIT), network_cursor)
    log_page = _paginate(
        window_logcat, _clamp_int(logcat_limit, 200, 1, MAX_PAGE_LIMIT), logcat_cursor, q=logcat_q
    )
    log_page["coverage"] = data["logcat_coverage"]
    snapshot = _device_snapshot(data["device_states"], start_ts, end_ts)
    evidence = {
        "device_state": snapshot,
        "network": net_page,
        "screenshots": window_shots,
        "logcat": log_page,
        "events": window_events,
    }
    selection_kind = kind or ("full" if abs(start_ts - start_dt.timestamp()) < 0.001 and abs(end_ts - end_dt.timestamp()) < 0.001 else "custom")
    return {
        "run": {
            "id": int(run.id),
            "status": str(run.status),
            "started_at": iso_ms(start_dt),
            "ended_at": iso_ms(end_dt),
            "range": {"start": iso_ms(start_dt), "end": iso_ms(end_dt)},
        },
        "selection": {
            "start": iso_ms(sel_start),
            "end": iso_ms(sel_end),
            "kind": selection_kind,
            "step_id": None,
            "clipped": clipped,
        },
        "layers": layer_status,
        "series": series,
        "tracks": tracks,
        "steps": [
            {key: value for key, value in item.items() if key not in ("started_ts", "ended_ts")}
            for item in window_steps
        ],
        "nodes": nodes,
        "evidence": evidence,
        "generated_at": now_iso(),
    }


def _public_node(item: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in item.items() if key != "at"}


def _build_tracks(entries: list[dict[str, Any]], want_layers: set[str]) -> dict[str, Any]:
    if "device_state" not in want_layers:
        return {}
    tracks: dict[str, dict[str, Any]] = {
        "memory": {"unit": "kb", "points": []},
        "battery": {"unit": "%", "points": []},
        "storage": {"unit": "kb", "points": []},
        "janky": {"unit": "%", "points": []},
    }
    for item in entries:
        ts = item.get("ts")
        app = item.get("app") if isinstance(item.get("app"), dict) else {}
        battery = item.get("battery") if isinstance(item.get("battery"), dict) else {}
        storage = item.get("storage") if isinstance(item.get("storage"), dict) else {}
        tracks["memory"]["points"].append(
            {"ts": ts, "pss_kb": app.get("pss_kb"), "rss_kb": app.get("rss_kb")}
        )
        tracks["battery"]["points"].append(
            {"ts": ts, "level": battery.get("level"), "charging": battery.get("charging")}
        )
        tracks["storage"]["points"].append(
            {"ts": ts, "free_kb": storage.get("free_kb"), "use_pct": storage.get("use_pct")}
        )
        if app.get("janky_pct") is not None:
            tracks["janky"]["points"].append({"ts": ts, "value": app.get("janky_pct")})
    return tracks


__all__ = [
    "DEFAULT_BUCKETS",
    "LAYERS_ALL",
    "app_fps_for_window",
    "build_series",
    "invalidate",
    "metrics_summary_from_artifacts",
    "parse_iso",
    "query_timeline",
]
