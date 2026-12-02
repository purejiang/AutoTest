"""报告节点树：父节点在前、子脚本内部节点紧跟父节点，并给出运行内节点地址。

节点 id 只在单个脚本内唯一；不同脚本的同名节点必须靠 `output.sub_script.parent_path`
区分。旧运行没有 parent_path 时按 `(depth-1, parent_step_id)` 回退。
"""

from __future__ import annotations

from typing import Any

from ..models import StepResult

# 节点路径分隔符：脚本内节点 id 不会含控制字符，用它拼接路径以区分不同脚本的同名节点。
NODE_PATH_SEP = "\x00"


def sub_script_meta(step: StepResult) -> dict[str, Any] | None:
    output = step.output if isinstance(step.output, dict) else {}
    meta = output.get("sub_script")
    if not isinstance(meta, dict):
        return None
    if not meta.get("parent_step_id"):
        return None
    return meta


def parent_path(meta: dict[str, Any]) -> list[str]:
    raw = meta.get("parent_path")
    if not isinstance(raw, list):
        return []
    return [str(part) for part in raw if isinstance(part, str) and str(part)]


def step_path(step: StepResult) -> str:
    """节点在本次运行里的完整原始 id 路径（root 节点就是 step_id）。"""
    meta = sub_script_meta(step)
    parts = parent_path(meta) if meta is not None else []
    return NODE_PATH_SEP.join([*parts, str(step.step_id)])


def node_address(step: StepResult, parent_address: str | None = None) -> str:
    """运行内 1-based 层级地址：root 为 ``1``，子节点为 ``父地址-本地序号``。

    旧运行/外部构造的行可能已经带 `output.node_address`，优先使用；否则按
    `step_index + 1` 计算。节点 id 只在脚本内唯一，地址用于跨脚本展示与产物命名。
    """
    output = step.output if isinstance(step.output, dict) else {}
    stored = output.get("node_address")
    if isinstance(stored, str) and stored.strip():
        return stored.strip()
    local = int(step.step_index or 0) + 1
    return f"{parent_address}-{local}" if parent_address else str(local)


def ordered_steps(
    steps: list[StepResult],
) -> list[tuple[StepResult, int, str | None, str]]:
    """父节点在前，子脚本内部节点紧跟父节点；返回 (step, depth, 子脚本名, 地址)。"""
    by_parent: dict[str, list[StepResult]] = {}
    by_depth: dict[str, list[StepResult]] = {}
    roots: list[StepResult] = []
    for step in steps:
        meta = sub_script_meta(step)
        if meta is None:
            roots.append(step)
            continue
        parent_id = str(meta["parent_step_id"])
        depth = int(meta.get("depth") or 1)
        path = parent_path(meta)
        if len(path) == depth:
            key = NODE_PATH_SEP.join(path)
            by_parent.setdefault(key, []).append(step)
        else:
            by_depth.setdefault(f"{depth - 1}{NODE_PATH_SEP}{parent_id}", []).append(step)
    ordered: list[tuple[StepResult, int, str | None, str]] = []
    seen: set[int] = set()

    def children_of(step: StepResult, depth: int) -> list[StepResult]:
        children = by_parent.get(step_path(step))
        if children:
            return children
        return by_depth.get(f"{depth}{NODE_PATH_SEP}{step.step_id}", [])

    def visit(step: StepResult, depth: int, parent_address: str | None) -> None:
        if int(step.id) in seen:
            return
        seen.add(int(step.id))
        children = children_of(step, depth)
        address = node_address(step, parent_address)
        # 第三个字段给 sub_script 容器行用：它调用的子脚本名只显示一次，
        # 子节点不再逐行重复同一个脚本名。
        target_script: str | None = None
        for child in children:
            child_meta = sub_script_meta(child) or {}
            name = str(child_meta.get("script_name") or "")
            if name:
                target_script = name
                break
        ordered.append((step, depth, target_script, address))
        for child in children:
            visit(child, depth + 1, address)

    for step in roots:
        visit(step, 0, None)
    for step in steps:
        if int(step.id) not in seen:
            meta = sub_script_meta(step) or {}
            visit(step, int(meta.get("depth") or 1), None)
    return ordered
