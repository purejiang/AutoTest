"""根变量文件读写（契约 §3）：``~/.autotest/variables.json``。

根变量是变量树的最顶层（L0），只用于主脚本变量默认值/运行参数值的引用。文件是
普通 JSON 对象 ``{name: value}``，可手改、可备份；保存采用同目录临时文件 +
``os.replace`` 原子替换，避免半截文件破坏正在启动的运行。
"""

from __future__ import annotations

import json
import os
import tempfile
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from .. import config
from ..errors import ApiError
from ..variables import (
    find_unresolved_references,
    find_variable_cycle,
    valid_variable_name,
)


def _path(path: Path | None = None) -> Path:
    return path or config.variables_file_path()


def _coerce_values(raw: Any, path: Path, *, source: str) -> dict[str, str]:
    """把 JSON/请求体对象规范成 ``dict[str, str]``；非法项收集后一次性报错。"""
    if not isinstance(raw, Mapping):
        raise ApiError(
            "VALIDATION_ERROR",
            f"根变量必须是 JSON 对象（{source}）",
            {"path": str(path)},
        )
    values: dict[str, str] = {}
    errors: list[dict[str, Any]] = []
    for key, value in raw.items():
        name = str(key)
        if not valid_variable_name(name):
            errors.append(
                {
                    "name": name,
                    "code": "invalid_name",
                    "message": "变量名只能包含字母、数字、下划线、点、短横线，且不能为空",
                }
            )
            continue
        if isinstance(value, str):
            text = value
        elif isinstance(value, bool):
            text = "true" if value else "false"
        elif isinstance(value, (int, float)):
            text = str(value)
        else:
            errors.append(
                {
                    "name": name,
                    "code": "invalid_value",
                    "message": "根变量值必须是字符串（数字/布尔会转成字符串）",
                }
            )
            continue
        values[name] = text
    if errors:
        raise ApiError(
            "VALIDATION_ERROR",
            "根变量校验失败",
            {"path": str(path), "errors": errors},
        )
    return values


def _validate_values(values: dict[str, str], path: Path) -> None:
    errors: list[dict[str, Any]] = []
    cycle = find_variable_cycle(values)
    if cycle:
        errors.append(
            {
                "code": "cycle",
                "cycle": cycle,
                "message": f"变量循环引用：{' → '.join(cycle)}",
            }
        )
    for item in find_unresolved_references(values):
        errors.append(
            {
                "name": item["name"],
                "ref": item["ref"],
                "code": "unknown_reference",
                "message": f"变量「{item['name']}」引用了不存在的根变量「{item['ref']}」",
            }
        )
    if errors:
        raise ApiError(
            "VALIDATION_ERROR",
            "根变量校验失败",
            {"path": str(path), "errors": errors},
        )


def load_root_variables(path: Path | None = None) -> dict[str, str]:
    """读取并校验根变量；文件不存在/空文件视为空对象。"""
    target = _path(path)
    if not target.exists():
        return {}
    try:
        text = target.read_text(encoding="utf-8-sig")
    except (OSError, UnicodeDecodeError) as exc:
        raise ApiError(
            "VALIDATION_ERROR",
            f"根变量文件读取失败：{target}",
            {"path": str(target), "reason": str(exc)},
        ) from exc
    if not text.strip():
        return {}
    try:
        raw = json.loads(text)
    except json.JSONDecodeError as exc:
        raise ApiError(
            "VALIDATION_ERROR",
            f"根变量文件不是合法 JSON：{target}",
            {
                "path": str(target),
                "line": exc.lineno,
                "column": exc.colno,
                "reason": exc.msg,
            },
        ) from exc
    values = _coerce_values(raw, target, source="文件")
    _validate_values(values, target)
    return values


def save_root_variables(values: Mapping[str, Any], path: Path | None = None) -> dict[str, str]:
    """校验并原子写入根变量，返回规范化后的值。"""
    target = _path(path)
    normalized = _coerce_values(values, target, source="请求")
    _validate_values(normalized, target)
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(
        dir=str(target.parent),
        prefix=".variables-",
        suffix=".tmp",
    )
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(normalized, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_path, target)
    except BaseException:
        tmp_path.unlink(missing_ok=True)
        raise
    return normalized


__all__ = ["load_root_variables", "save_root_variables"]
