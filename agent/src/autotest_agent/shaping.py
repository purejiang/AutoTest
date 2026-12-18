"""CLI / MCP 共用的结果整理：分页、截断、字段选择与脱敏。

所有长度阈值集中在这里，CLI 与 MCP 共用同一套结果形状。
"""

from __future__ import annotations

import copy
import json
from typing import Any

DEFAULT_LIST_LIMIT = 20
DEFAULT_STEP_LIMIT = 50
MAX_LIST_LIMIT = 200
MAX_STEP_LIMIT = 200
MAX_OUTPUT_CHARS = 8000
MAX_UI_NODES = 100
MAX_UI_TEXT_CHARS = 200
MAX_UI_DEPTH = 20
MAX_ARTIFACTS = 200

TERMINAL_RUN_STATUSES = frozenset({"succeeded", "partial", "failed", "aborted", "stopped", "interrupted"})
ACTIVE_RUN_STATUSES = frozenset({"queued", "running", "paused", "stopping"})

_VALUE_MAP_KEYS = frozenset({"variables", "resolved_variables", "effective_variables"})


def clamp_limit(value: int | None, *, default: int = DEFAULT_LIST_LIMIT, maximum: int = MAX_LIST_LIMIT) -> int:
    try:
        number = int(default if value is None else value)
    except (TypeError, ValueError):
        number = default
    return max(1, min(number, maximum))


def clamp_offset(value: int | None) -> int:
    try:
        number = int(0 if value is None else value)
    except (TypeError, ValueError):
        number = 0
    return max(0, number)


def redact_details(details: Any) -> Any:
    """递归脱敏错误详情：保留键名与结构，只把参数值替换为 ``"[redacted]"``。"""
    if isinstance(details, dict):
        result: dict[str, Any] = {}
        for key, value in details.items():
            if key in _VALUE_MAP_KEYS and isinstance(value, dict):
                result[key] = {str(name): "[redacted]" for name in value}
            elif key in _VALUE_MAP_KEYS and isinstance(value, list):
                result[key] = "[redacted]"
            else:
                result[key] = redact_details(value)
        return result
    if isinstance(details, list):
        return [redact_details(item) for item in details]
    if isinstance(details, tuple):
        return [redact_details(item) for item in details]
    return details


def truncate_text(text: str, limit: int = MAX_OUTPUT_CHARS) -> tuple[str, bool, int]:
    """截断长文本并附明确标记；返回 (文本, 是否截断, 原始字符数)。"""
    original = len(text)
    if original <= limit:
        return text, False, original
    return f"{text[:limit]}\n…[truncated, original {original} chars]", True, original


def _truncate_deep(value: Any, limit: int, state: dict[str, Any]) -> Any:
    if isinstance(value, str):
        text, truncated, original = truncate_text(value, limit)
        if truncated:
            state["truncated"] = True
            state["original_chars"] += original
        return text
    if isinstance(value, dict):
        return {str(key): _truncate_deep(item, limit, state) for key, item in value.items()}
    if isinstance(value, list):
        return [_truncate_deep(item, limit, state) for item in value]
    return value


def shape_step(step: dict[str, Any], *, max_chars: int = MAX_OUTPUT_CHARS) -> dict[str, Any]:
    """整理单个步骤结果；长 output 截断并明确标记，不丢状态/错误/耗时。"""
    output = step.get("output")
    state = {"truncated": False, "original_chars": 0}
    shaped_output: Any = None
    if output is not None:
        shaped_output = _truncate_deep(output, max_chars, state)
        if state["truncated"]:
            # 序列化后的总长度也可能超限：保底截断预览，避免单步返回过大。
            dumped = json.dumps(shaped_output, ensure_ascii=False)
            if len(dumped) > max_chars * 2:
                shaped_output = {
                    "preview": dumped[: max_chars * 2] + "\n…[truncated]",
                    "truncated": True,
                }
    item: dict[str, Any] = {
        "id": step.get("id"),
        "step_id": step.get("step_id"),
        "step_name": step.get("step_name"),
        "step_type": step.get("step_type"),
        "step_index": step.get("step_index"),
        "status": step.get("status"),
        "attempts": step.get("attempts"),
        "started_at": step.get("started_at"),
        "ended_at": step.get("ended_at"),
        "duration_ms": step.get("duration_ms"),
        "error": step.get("error"),
        "output": shaped_output,
    }
    if state["truncated"]:
        item["output_truncated"] = True
        item["output_original_chars"] = state["original_chars"]
    return item


def shape_artifact(artifact: dict[str, Any]) -> dict[str, Any]:
    """产物引用：只暴露 id/类型/名称/URL/关联步骤等，不返回服务器本地路径。"""
    return {
        "id": artifact.get("id"),
        "run_id": artifact.get("run_id"),
        "step_result_id": artifact.get("step_result_id"),
        "kind": artifact.get("kind"),
        "name": artifact.get("name"),
        "url": artifact.get("url"),
        "size": artifact.get("size"),
        "created_at": artifact.get("created_at"),
    }


def _progress(run: dict[str, Any]) -> dict[str, Any]:
    try:
        step_index = int(run.get("step_index") or 0)
    except (TypeError, ValueError):
        step_index = 0
    try:
        total_steps = int(run.get("total_steps") or 0)
    except (TypeError, ValueError):
        total_steps = 0
    percent: int | None = None
    if total_steps > 0:
        percent = max(0, min(100, int(round(step_index * 100 / total_steps))))
    return {
        "step_index": step_index,
        "total_steps": total_steps,
        "percent": percent,
        "current_step_id": run.get("current_step_id"),
    }


def shape_run(run: dict[str, Any]) -> dict[str, Any]:
    """运行摘要：白名单字段 + 进度；绝不回显 variables / effective_variables 值。"""
    return {
        "id": run.get("id"),
        "script_id": run.get("script_id"),
        "script_name": run.get("script_name"),
        "device_serial": run.get("device_serial"),
        "status": run.get("status"),
        "started_at": run.get("started_at"),
        "ended_at": run.get("ended_at"),
        "created_at": run.get("created_at"),
        "current_step_id": run.get("current_step_id"),
        "step_index": run.get("step_index"),
        "total_steps": run.get("total_steps"),
        "progress": _progress(run),
        "error": run.get("error"),
        "summary": run.get("summary"),
    }


def shape_run_detail(
    run: dict[str, Any],
    *,
    step_limit: int = DEFAULT_STEP_LIMIT,
    step_offset: int = 0,
) -> dict[str, Any]:
    """运行详情：摘要 + 分页步骤 + 产物引用；去掉运行变量值。"""
    limit = clamp_limit(step_limit, default=DEFAULT_STEP_LIMIT, maximum=MAX_STEP_LIMIT)
    offset = clamp_offset(step_offset)
    raw_steps = run.get("steps") if isinstance(run.get("steps"), list) else []
    total_steps = len(raw_steps)
    page = raw_steps[offset : offset + limit]
    raw_artifacts = run.get("artifacts") if isinstance(run.get("artifacts"), list) else []
    artifacts = [shape_artifact(item) for item in raw_artifacts[:MAX_ARTIFACTS]]
    detail = shape_run(run)
    detail.update(
        {
            "script_missing": bool(run.get("script_missing")),
            "steps": [shape_step(step) for step in page if isinstance(step, dict)],
            "steps_total": total_steps,
            "steps_limit": limit,
            "steps_offset": offset,
            "steps_has_more": offset + len(page) < total_steps,
            "artifacts": artifacts,
            "artifacts_total": len(raw_artifacts),
            "artifacts_truncated": len(raw_artifacts) > MAX_ARTIFACTS,
        }
    )
    return detail


def shape_script_summary(script: dict[str, Any]) -> dict[str, Any]:
    notes = str(script.get("notes") or "")
    notes, _, _ = truncate_text(notes, 500)
    return {
        "id": script.get("id"),
        "name": script.get("name"),
        "notes": notes,
        "source": script.get("source"),
        "schema_version": script.get("schema_version"),
        "step_count": script.get("step_count"),
        "variable_count": script.get("variable_count"),
        "sub_script_count": script.get("sub_script_count"),
        "project_id": script.get("project_id"),
        "enabled": script.get("enabled"),
        "disabled_reason": script.get("disabled_reason"),
        "created_at": script.get("created_at"),
        "updated_at": script.get("updated_at"),
        "last_run": script.get("last_run"),
    }


def shape_script(script: dict[str, Any]) -> dict[str, Any]:
    """脚本详情：保留完整 data 供外部 AI 修改，附带版本 updated_at。"""
    return {
        "id": script.get("id"),
        "name": script.get("name"),
        "notes": script.get("notes"),
        "source": script.get("source"),
        "origin_recording_id": script.get("origin_recording_id"),
        "schema_version": script.get("schema_version"),
        "step_count": script.get("step_count"),
        "variable_count": script.get("variable_count"),
        "sub_script_count": script.get("sub_script_count"),
        "project_id": script.get("project_id"),
        "enabled": script.get("enabled"),
        "disabled_reason": script.get("disabled_reason"),
        "created_at": script.get("created_at"),
        "updated_at": script.get("updated_at"),
        "last_run": script.get("last_run"),
        "data": copy.deepcopy(script.get("data")),
    }
