"""变量引用解析与校验：``{{var}}`` 循环/未知引用检测，以及分层作用域解析。

变量分三层（契约 §3）：
- L0 根变量：``~/.autotest/variables.json``，只用于主脚本变量默认值/运行参数值；
- L1 主脚本变量：脚本 data.variables，运行时固定参数表；
- L2 子脚本变量：子脚本自己的 variables + 父级 sub_script 显式映射。

解析只发生在“变量值”这一层；节点字段插值仍由 runner 单遍完成。
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping

_VAR_RE = re.compile(r"\{\{\s*([A-Za-z0-9_.\-]+)\s*\}\}")
_VAR_NAME_RE = re.compile(r"^[A-Za-z0-9_.\-]+$")


def valid_variable_name(name: str) -> bool:
    """变量名必须能被插值正则匹配（字母/数字/下划线/点/短横线）。"""
    return bool(name) and _VAR_NAME_RE.fullmatch(name) is not None


def find_variable_cycle(values: Mapping[str, str]) -> list[str] | None:
    """返回循环路径（如 ``['name','name']`` / ``['a','b','a']``），无循环返回 None。"""
    state: dict[str, int] = {}
    stack: list[str] = []

    def visit(name: str) -> list[str] | None:
        if name not in values:
            return None
        current = state.get(name)
        if current == 1:
            start = stack.index(name)
            return [*stack[start:], name]
        if current == 2:
            return None
        state[name] = 1
        stack.append(name)
        for ref in _VAR_RE.findall(str(values.get(name) or "")):
            if ref not in values:
                continue
            cycle = visit(ref)
            if cycle:
                return cycle
        stack.pop()
        state[name] = 2
        return None

    for name in values:
        cycle = visit(str(name))
        if cycle:
            return cycle
    return None


def interpolate_text(text: str, values: Mapping[str, str]) -> str:
    """把一段文本里的 ``{{name}}`` 用 values 替换；未知引用保持原样（单遍）。"""
    return _VAR_RE.sub(
        lambda match: str(values.get(match.group(1), match.group(0))),
        text,
    )


def find_unresolved_references(
    values: Mapping[str, str],
    outer: Mapping[str, str] | None = None,
) -> list[dict[str, str]]:
    """找出 ``values`` 里引用不到的名字。

    引用源 = ``outer`` + ``values``（``values`` 优先）。返回 ``[{name, ref}]``；
    只检查原始值里的引用，递归链上的未知引用会由被引用值自己产生一条记录。
    """
    scope = {str(key): str(value) for key, value in (outer or {}).items()}
    scope.update({str(key): str(value) for key, value in values.items()})
    out: list[dict[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for name, value in values.items():
        for ref in _VAR_RE.findall(str(value)):
            key = (str(name), ref)
            if ref in scope or key in seen:
                continue
            seen.add(key)
            out.append({"name": str(name), "ref": ref})
    return out


def resolve_variables(
    values: Mapping[str, str],
    outer: Mapping[str, str] | None = None,
) -> tuple[dict[str, str], list[str] | None, list[dict[str, str]]]:
    """递归解析 ``values`` 中的 ``{{ref}}``，``outer`` 作为外层作用域（同名时 values 优先）。

    返回 ``(解析结果, 循环路径, 未解析引用)``。
    - 支持字符串内嵌引用：``nice {{A}}`` → ``nice great``；
    - 未知引用/循环引用保留字面量（``{{name}}``），由调用方决定是否报错；
    - 只返回 ``values`` 里的键，``outer`` 只作为引用源。
    """
    outer_scope = {str(key): str(value) for key, value in (outer or {}).items()}
    table = {str(key): str(value) for key, value in values.items()}
    scope = {**outer_scope, **table}
    resolved: dict[str, str] = {}
    cycle: list[str] | None = None

    def resolve(name: str, stack: list[str]) -> str:
        nonlocal cycle
        if name in resolved:
            return resolved[name]
        if name in stack:
            if cycle is None:
                start = stack.index(name)
                cycle = [*stack[start:], name]
            return "{{" + name + "}}"
        if name not in scope:
            return "{{" + name + "}}"
        stack.append(name)
        try:
            value = str(scope[name])
            out = _VAR_RE.sub(lambda match: resolve(match.group(1), stack), value)
        finally:
            stack.pop()
        resolved[name] = out
        return out

    for name in table:
        resolve(name, [])
    return (
        {name: resolved.get(name, table[name]) for name in table},
        cycle,
        find_unresolved_references(table, outer_scope),
    )


def missing_required_variables(
    required: Iterable[str],
    values: Mapping[str, str],
) -> list[str]:
    """必填参数里解析后为空/纯空白的名字（去重、排序）。

    只检查传入的 required 名单；“必填但没声明”由脚本校验负责报错。
    """
    missing = {
        str(name)
        for name in required
        if str(values.get(str(name), "")).strip() == ""
    }
    return sorted(missing)


__all__ = [
    "find_unresolved_references",
    "find_variable_cycle",
    "interpolate_text",
    "missing_required_variables",
    "resolve_variables",
    "valid_variable_name",
]
