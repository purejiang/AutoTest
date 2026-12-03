"""根变量 API（契约 §3/§7.7）：控制台「根变量」表单的唯一读写入口。"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter

from .. import config
from ..api_schemas import RootVariablesOut, RootVariablesUpdate
from ..services import variable_service

router = APIRouter(prefix="/api/variables", tags=["variables"])


@router.get("", response_model=RootVariablesOut)
def get_root_variables() -> dict[str, Any]:
    path = config.variables_file_path()
    return {"variables": variable_service.load_root_variables(path), "path": str(path)}


@router.put("", response_model=RootVariablesOut)
def put_root_variables(payload: RootVariablesUpdate) -> dict[str, Any]:
    path = config.variables_file_path()
    values = variable_service.save_root_variables(payload.variables, path)
    return {"variables": values, "path": str(path)}


__all__ = ["router"]
