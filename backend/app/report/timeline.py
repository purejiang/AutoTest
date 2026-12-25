"""运行时间线：把 logcat、域名抓包与设备状态按时间窗口归到节点。

logcat 由 `adb logcat -v time` 写出，行首是设备本地时间 `MM-DD HH:MM:SS.mmm`（没有年份/
时区）；这里用后端本地时区补全年份/时区，与 `StepResult.started_at/ended_at`（UTC ISO）比较。
因此要求设备时区与后端一致（同机部署时成立），否则时间线会整体偏移——原始文件仍完整保留。

网络记录来自 `network` JSONL 的 `ts`（后端 `now_iso()`，UTC），可直接比较。
设备状态记录来自 `device_state` JSONL 的 `ts`（后端 UTC），同样可直接比较。

产物：
- `steps`: step_result_id -> {logcat: [...], network: [...], event: [...], device_state: [...]}
- `timeline`: 节点开始/结束 + 全部日志/域名/事件/设备状态，按时间排序
- `unassigned`: 落在所有节点窗口之外的日志/请求/事件/设备状态
"""

from __future__ import annotations

import json
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

# `06-12 10:00:00.000 ...`，logcat -v time / -v threadtime 的前缀一致。
_LOGCAT_TS = re.compile(r"^(\d{2})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})\.(\d{3})\s+(.*)$")
# 两种常见正文：`I/App( 123): msg` 与 `1234  5678 I App : msg`
_LOGCAT_TIME_BODY = re.compile(r"([VDIWEF])/([^(:]+)\(\s*\d+\):\s?(.*)$")
_LOGCAT_THREADTIME_BODY = re.compile(r"\d+\s+\d+\s+([VDIWEF])\s+(.+?)\s*:\s?(.*)$")


def _parse_iso(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed


def _local_tz() -> Any:
    # 后端进程所在时区；logcat 是设备本地时间，同机部署时两者一致。
    return datetime.now().astimezone().tzinfo


def _logcat_datetime(line: str, base: datetime) -> datetime | None:
    match = _LOGCAT_TS.match(line)
    if match is None:
        return None
    month, day, hour, minute, second, millis = (int(part) for part in match.groups()[:6])
    year = base.year
    # 跨年：12 月的日志配到 1 月的运行（或反之）时修正年份。
    if month - base.month > 6:
        year -= 1
    elif base.month - month > 6:
        year += 1
    try:
        return datetime(
            year, month, day, hour, minute, second, millis * 1000, tzinfo=_local_tz()
        )
    except ValueError:
        return None


def _logcat_body(rest: str) -> tuple[str, str, str]:
    """返回 (level, tag, message)；解析不了时 level/tag 为空、message 为整行。"""
    match = _LOGCAT_TIME_BODY.search(rest) or _LOGCAT_THREADTIME_BODY.search(rest)
    if match is None:
        return "", "", rest.strip()
    return match.group(1), match.group(2).strip(), match.group(3).strip()


def read_logcat(path: Path, base: datetime) -> list[dict[str, Any]]:
    """把 logcat 文件转成带绝对时间的条目；续行（堆栈）跟随上一条。"""
    try:
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:  # pragma: no cover - 读取失败不拖垮报告
        return []
    entries: list[dict[str, Any]] = []
    for line in lines:
        if not line.strip() or line.startswith("--------- beginning of"):
            continue
        at = _logcat_datetime(line, base)
        if at is not None:
            rest = _LOGCAT_TS.match(line).group(7) if _LOGCAT_TS.match(line) else line
            level, tag, message = _logcat_body(rest)
            entries.append(
                {
                    "at": at.timestamp(),
                    "kind": "logcat",
                    "ts": at.isoformat(timespec="milliseconds"),
                    "level": level,
                    "tag": tag,
                    "text": message or line,
                    "raw": line,
                }
            )
        elif entries and (line.startswith((" ", "\t")) or entries[-1]["kind"] == "logcat"):
            # 堆栈等续行：沿用上一条时间，文本追加到上一条（保留完整现场）。
            entries[-1]["text"] = f"{entries[-1]['text']}\n{line}"
            entries[-1]["raw"] = f"{entries[-1]['raw']}\n{line}"
    return entries


def read_network(path: Path) -> list[dict[str, Any]]:
    """读取域名 JSONL；ts 非法/缺失的行跳过。"""
    entries: list[dict[str, Any]] = []
    try:
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:  # pragma: no cover
        return []
    for line in lines:
        try:
            record = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(record, dict):
            continue
        parsed = _parse_iso(record.get("ts"))
        if parsed is None:
            continue
        host = str(record.get("host") or "")
        port = record.get("port")
        scheme = str(record.get("scheme") or "")
        method = str(record.get("method") or "")
        path = str(record.get("path") or "")
        status = record.get("status")
        entry: dict[str, Any] = {
            "at": parsed.timestamp(),
            "kind": "network",
            "ts": parsed.isoformat(timespec="milliseconds"),
            "host": host,
            "port": port,
            "scheme": scheme,
            "text": f"{host}:{port} {scheme}".strip(),
            "raw": record,
        }
        if method:
            entry["method"] = method
        if path:
            entry["path"] = path
        if isinstance(status, int):
            entry["status"] = status
        result = record.get("result")
        if result not in (None, ""):
            entry["result"] = str(result)
        duration_ms = record.get("duration_ms")
        if isinstance(duration_ms, int | float) and not isinstance(duration_ms, bool):
            entry["duration_ms"] = duration_ms
        entries.append(entry)
    return entries


NETWORK_LABELS = {
    "wifi": "Wi‑Fi",
    "mobile": "移动网络",
    "ethernet": "以太网",
    "other": "其他网络",
    "none": "无网络",
    "unknown": "网络未知",
}


def as_number(value: Any) -> int | float | None:
    """把 JSON 里的数值字段转成 int/float；None、bool、非法字符串一律当作未知。"""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, int | float):
        return value
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return None
        try:
            return float(text) if ("." in text or "e" in text.lower()) else int(text)
        except ValueError:
            return None
    return None


def format_kb(value: Any) -> str:
    """KB 数值转可读容量（GB/MB/KB）；未知返回「—」。"""
    number = as_number(value)
    if number is None:
        return "—"
    sign = "-" if number < 0 else ""
    number = abs(number)
    if number >= 1024 * 1024:
        return f"{sign}{number / (1024 * 1024):.1f} GB"
    if number >= 1024:
        return f"{sign}{number / 1024:.1f} MB"
    return f"{sign}{number:.0f} KB"


def format_pct(value: Any) -> str:
    number = as_number(value)
    if number is None:
        return "—"
    if float(number).is_integer():
        return f"{int(number)}%"
    return f"{float(number):.1f}%"


def network_label(value: Any, default: str = "—") -> str:
    """网络类型 → 中文标签；未知/缺失走 default（设备状态文本默认「网络未知」）。"""
    key = str(value or "").strip().lower()
    if not key:
        return default
    if key in NETWORK_LABELS:
        return NETWORK_LABELS[key]
    return key


def storage_text(storage: Any) -> str:
    """存储摘要：「剩余 62.5 GB (74%)」；字段缺失时逐级降级，完全不报错。"""
    if not isinstance(storage, dict):
        return "—"
    free = as_number(storage.get("free_kb"))
    pct = as_number(storage.get("use_pct"))
    used = as_number(storage.get("used_kb"))
    total = as_number(storage.get("total_kb"))
    if free is not None:
        text = f"剩余 {format_kb(free)}"
        if pct is not None:
            text += f" ({format_pct(pct)})"
        return text
    if pct is not None:
        return f"已用 {format_pct(pct)}"
    if used is not None and total:
        return f"已用 {format_kb(used)} / {format_kb(total)}"
    if used is not None:
        return f"已用 {format_kb(used)}"
    if total is not None:
        return f"总容量 {format_kb(total)}"
    return "—"


def device_state_text(record: dict[str, Any]) -> str:
    """设备状态一条记录的可读摘要，例如「存储剩余 62.5 GB (74%) · Wi‑Fi」。"""
    parts: list[str] = []
    storage = record.get("storage")
    storage_value = storage_text(storage)
    if storage_value != "—":
        parts.append(f"存储{storage_value}")
    network = record.get("network")
    if isinstance(network, dict):
        parts.append(network_label(network.get("type"), default="网络未知"))
        if network.get("airplane") is True:
            parts.append("飞行模式")
    return " · ".join(parts) or "设备状态"


def read_device_state(path: Path) -> list[dict[str, Any]]:
    """读取 device_state JSONL；ts 非法/缺失、坏行与非对象行跳过，字段缺失降级为空。"""
    entries: list[tuple[int, dict[str, Any]]] = []
    try:
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:  # pragma: no cover - 读取失败不拖垮报告
        return []
    for order, line in enumerate(lines):
        try:
            record = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(record, dict):
            continue
        parsed = _parse_iso(record.get("ts"))
        if parsed is None:
            continue
        storage = record.get("storage")
        network = record.get("network")
        battery = record.get("battery")
        app = record.get("app")
        entry: dict[str, Any] = {
            "at": parsed.timestamp(),
            "kind": "device_state",
            "ts": parsed.isoformat(timespec="milliseconds"),
            "trigger": str(record.get("trigger") or ""),
            "storage": storage if isinstance(storage, dict) else None,
            "network": network if isinstance(network, dict) else None,
            "battery": battery if isinstance(battery, dict) else None,
            "app": app if isinstance(app, dict) else None,
            "text": device_state_text(record),
            "raw": record,
        }
        device = record.get("device")
        if isinstance(device, dict) and any(
            device.get(key) is not None for key in ("model", "android", "sdk")
        ):
            entry["device"] = device
        for key in ("step_id", "node_address", "step_result_id"):
            if record.get(key) is not None:
                entry[key] = record.get(key)
        entries.append((order, entry))
    entries.sort(key=lambda pair: (float(pair[1]["at"]), pair[0]))
    return [entry for _order, entry in entries]


def read_events(events: list[Any]) -> list[dict[str, Any]]:
    """把 run_events 转成时间线条目（操作/状态/日志事件）。"""
    entries: list[dict[str, Any]] = []
    for event in events:
        parsed = _parse_iso(getattr(event, "created_at", None))
        if parsed is None:
            continue
        event_type = str(getattr(event, "type", "") or "event")
        payload = getattr(event, "payload", None)
        text = ""
        if isinstance(payload, dict) and payload:
            try:
                text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
            except (TypeError, ValueError):  # pragma: no cover
                text = str(payload)
            if len(text) > 300:
                text = text[:300] + "…"
        entries.append(
            {
                "at": parsed.timestamp(),
                "kind": "event",
                "ts": parsed.isoformat(timespec="milliseconds"),
                "event_type": event_type,
                "text": text or event_type,
                "raw": payload,
            }
        )
    return entries


def _step_windows(
    steps: list[Any],
    run_started: datetime | None,
    run_ended: datetime | None,
) -> list[tuple[Any, datetime, datetime]]:
    windows: list[tuple[Any, datetime, datetime]] = []
    fallback = run_started or datetime.now(UTC)
    for index, step in enumerate(steps):
        start = _parse_iso(getattr(step, "started_at", None)) or fallback
        end = _parse_iso(getattr(step, "ended_at", None))
        if end is None:
            next_started = (
                _parse_iso(getattr(steps[index + 1], "started_at", None))
                if index + 1 < len(steps)
                else None
            )
            end = next_started or run_ended or datetime.now(UTC)
        if end < start:
            end = start
        windows.append((step, start, end))
        fallback = end
    return windows


def build_timeline(
    steps: list[Any],
    logcat_paths: list[Path],
    network_paths: list[Path],
    run_started_at: str | None = None,
    run_ended_at: str | None = None,
    events: list[Any] | None = None,
    device_state_paths: list[Path] | None = None,
) -> dict[str, Any]:
    """按节点时间窗归类日志/域名/设备状态，并生成合并时间线。"""
    run_started = _parse_iso(run_started_at) or datetime.now(UTC)
    run_ended = _parse_iso(run_ended_at)
    base = run_started.astimezone(_local_tz())
    windows = _step_windows(steps, run_started, run_ended)

    entries: list[dict[str, Any]] = []
    for path in logcat_paths:
        entries.extend(read_logcat(path, base))
    for path in network_paths:
        entries.extend(read_network(path))
    entries.extend(read_events(events or []))
    for path in device_state_paths or []:
        entries.extend(read_device_state(path))

    per_step: dict[int, dict[str, list[dict[str, Any]]]] = {
        int(step.id): {"logcat": [], "network": [], "event": [], "device_state": []}
        for step in steps
    }
    step_by_result_id = {int(step.id): step for step in steps}
    unassigned: list[dict[str, Any]] = []
    for event in entries:
        at = datetime.fromtimestamp(float(event["at"]), tz=UTC)
        matched = None
        if event["kind"] == "device_state" and event.get("step_result_id") is not None:
            # 失败快照可能晚于节点 ended_at（先写终态再截图/采样），按显式 step_result_id 归属。
            try:
                matched = step_by_result_id.get(int(event["step_result_id"]))
            except (TypeError, ValueError):
                matched = None
        if matched is None:
            matched = next(
                (step for step, start, end in windows if start <= at < end),
                None,
            )
        if matched is None:
            unassigned.append(event)
            continue
        event = {
            **event,
            "step_id": matched.step_id,
            "step_name": matched.step_name,
            "step_index": matched.step_index,
        }
        per_step[int(matched.id)].setdefault(str(event["kind"]), []).append(event)

    markers: list[dict[str, Any]] = []
    for step, start, end in windows:
        markers.append(
            {
                "at": start.timestamp(),
                "kind": "step_start",
                "step_id": step.step_id,
                "step_name": step.step_name,
                "step_index": step.step_index,
                "ts": start.astimezone(_local_tz()).isoformat(timespec="milliseconds"),
                "text": f"开始 {step.step_name or step.step_id}",
            }
        )
        markers.append(
            {
                "at": end.timestamp(),
                "kind": "step_end",
                "step_id": step.step_id,
                "step_name": step.step_name,
                "step_index": step.step_index,
                "ts": end.astimezone(_local_tz()).isoformat(timespec="milliseconds"),
                "text": f"结束 {step.step_name or step.step_id}",
            }
        )

    timeline = sorted(
        [*markers, *entries],
        key=lambda item: (float(item["at"]), 0 if item["kind"].startswith("step_") else 1),
    )
    return {
        "steps": per_step,
        "timeline": timeline,
        "unassigned": unassigned,
        "counts": {
            "logcat": sum(1 for event in entries if event["kind"] == "logcat"),
            "network": sum(1 for event in entries if event["kind"] == "network"),
            "event": sum(1 for event in entries if event["kind"] == "event"),
            "device_state": sum(1 for event in entries if event["kind"] == "device_state"),
            "assigned": len(entries) - len(unassigned),
            "unassigned": len(unassigned),
        },
        "window": {
            "start": run_started.astimezone(_local_tz()).isoformat(timespec="milliseconds"),
            "end": (run_ended or datetime.now(UTC)).astimezone(_local_tz()).isoformat(timespec="milliseconds"),
        },
    }


__all__ = [
    "NETWORK_LABELS",
    "as_number",
    "build_timeline",
    "device_state_text",
    "format_kb",
    "format_pct",
    "network_label",
    "read_device_state",
    "read_events",
    "read_logcat",
    "read_network",
    "storage_text",
]
