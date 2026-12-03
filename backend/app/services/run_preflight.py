"""运行前预检：递归检查 sub_script 的必填参数。

主脚本的必填参数在 ``create_run`` 里已经按解析后的参数表校验；这里继续沿
``sub_script`` 调用树往下走，用父脚本解析后的参数表插值映射值，进入子脚本前
就发现“必填但为空”的配置问题，避免已经创建 Run / 占用设备后才在子脚本节点失败。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from ..errors import ApiError
from ..variables import (
    interpolate_text,
    missing_required_variables,
    resolve_variables,
)
from . import script_service

# 与 runner.context.MAX_SUB_DEPTH 保持一致；单独定义避免 services -> runner 依赖。
MAX_PREFLIGHT_DEPTH = 5


def _str_map(value: Any) -> dict[str, str]:
    if not isinstance(value, Mapping):
        return {}
    return {str(key): str(item) for key, item in value.items()}


def _required_names(value: Any) -> list[str]:
    if not isinstance(value, list):
        return []
    return [str(item) for item in value]


def missing_required_in_sub_scripts(
    script_data: Mapping[str, Any],
    variables: Mapping[str, str],
) -> list[dict[str, Any]]:
    """返回子脚本必填为空的调用链问题（按执行顺序）。

    每个问题：
    ``{script_id, script_name, missing: [name], path: [{step_id, step_name}]}``；
    path 是从主脚本起经过的 sub_script 节点，最后一项是直接调用该子脚本的节点。
    """
    cache: dict[str, dict[str, Any] | None] = {}

    def read_child(child_id: str) -> dict[str, Any] | None:
        if child_id in cache:
            return cache[child_id]
        try:
            data = script_service.read_script_data(child_id)
        except ApiError:
            data = None
        cache[child_id] = data
        return data

    def walk(
        data: Mapping[str, Any],
        table: Mapping[str, str],
        path: list[dict[str, str]],
        depth: int,
        seen: set[str],
    ) -> list[dict[str, Any]]:
        issues: list[dict[str, Any]] = []
        steps = data.get("steps")
        if not isinstance(steps, list):
            return issues
        for step in steps:
            if not isinstance(step, Mapping) or step.get("type") != "sub_script":
                continue
            # 禁用节点运行时不执行，不参与预检。
            if step.get("enabled") is False:
                continue
            params = step.get("params")
            if not isinstance(params, Mapping):
                continue
            child_id = str(params.get("script_id") or "")
            if not child_id:
                continue
            child = read_child(child_id)
            if child is None:
                # 子脚本不存在/读不到由 create_run 的 missing_sub_script 预检负责。
                continue
            mapping = _str_map(params.get("variables"))
            mapped = {
                key: interpolate_text(value, table)
                for key, value in mapping.items()
                if value != ""
            }
            child_defaults = _str_map(child.get("variables"))
            resolved, _cycle, _unresolved = resolve_variables({**child_defaults, **mapped})
            missing = missing_required_variables(
                _required_names(child.get("required_variables")),
                resolved,
            )
            step_path = [
                *path,
                {
                    "step_id": str(step.get("id") or ""),
                    "step_name": str(step.get("name") or ""),
                },
            ]
            if missing:
                issues.append(
                    {
                        "script_id": child_id,
                        "script_name": str(child.get("name") or child_id),
                        "missing": missing,
                        "path": step_path,
                    }
                )
                continue
            if depth < MAX_PREFLIGHT_DEPTH and child_id not in seen:
                issues.extend(
                    walk(
                        child,
                        resolved,
                        step_path,
                        depth + 1,
                        {*seen, child_id},
                    )
                )
        return issues

    return walk(script_data, variables, [], 0, set())


def format_issue(issue: Mapping[str, Any]) -> str:
    """把一条预检问题转成可直接展示的中文错误。"""
    path = issue.get("path") if isinstance(issue.get("path"), list) else []
    step = path[-1] if path and isinstance(path[-1], Mapping) else {}
    step_id = str(step.get("step_id") or "")
    step_name = str(step.get("step_name") or "")
    where = f"（调用节点 {step_id} {step_name}）" if step_id or step_name else ""
    missing = "、".join(str(name) for name in (issue.get("missing") or []))
    return f"子脚本「{issue.get('script_name') or issue.get('script_id')}」的必填参数为空：{missing}{where}"


__all__ = ["format_issue", "missing_required_in_sub_scripts"]
