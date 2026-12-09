"""项目 API（契约 §7.8）：脚本归属分组的 CRUD。

- 项目注册表是 `<scripts_dir>/.projects.json`（services/project_service.py）；脚本只存 project_id；
- `DELETE /api/projects/{id}`：项目非空且未给 `move_to` → 409；给了则把成员迁过去
  （`move_to=none` = 未归类），单条迁移失败不影响其他（汇总进 failed）；
- 业务错误一律 `ApiError`（统一信封）。
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from ..api_schemas import (
    ProjectCreateRequest,
    ProjectListOut,
    ProjectOut,
    ProjectUpdateRequest,
)
from ..deps import get_db
from ..services import project_service

router = APIRouter(prefix="/api/projects", tags=["projects"])


@router.get("", response_model=ProjectListOut)
def list_projects() -> dict[str, Any]:
    items = [project_service.project_view(item) for item in project_service.load_projects()]
    return {"items": items, "total": len(items)}


@router.post("", response_model=ProjectOut)
def create_project(payload: ProjectCreateRequest) -> dict[str, Any]:
    return project_service.create_project(payload.name, color=payload.color, notes=payload.notes)


@router.get("/{project_id}", response_model=ProjectOut)
def get_project(project_id: str) -> dict[str, Any]:
    return project_service.project_view(project_service.require_project(project_id))


@router.put("/{project_id}", response_model=ProjectOut)
def update_project(project_id: str, payload: ProjectUpdateRequest) -> dict[str, Any]:
    fields = {
        key: getattr(payload, key) for key in ("name", "color", "notes") if key in payload.model_fields_set
    }
    return project_service.update_project(project_id, **fields)


@router.delete("/{project_id}")
def delete_project(
    project_id: str,
    move_to: str | None = Query(None),
    session: Session = Depends(get_db),
) -> dict[str, Any]:
    """删除项目；非空项目必须带 move_to（项目 id 或 none），成员脚本逐个迁移。"""
    return project_service.delete_project(
        session, project_id, move_to=move_to, move_given=move_to is not None
    )


__all__ = ["router"]
