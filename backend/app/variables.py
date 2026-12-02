"""变量值引用校验：检测 ``{{var}}`` 自引用/循环引用。"""

from __future__ import annotations

import re
from collections.abc import Mapping

_VAR_RE = re.compile(r"\{\{\s*([A-Za-z0-9_.\-]+)\s*\}\}")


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


__all__ = ["find_variable_cycle"]
