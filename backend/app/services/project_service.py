"""项目 = 脚本的归属分组（契约 §2.2 / §7.8）：一个脚本最多属于一个项目，未归类也是一种归属。

- **注册表是一个 JSON 文件**：`<scripts_dir>/.projects.json`（与脚本同进退、原子写、可手改）：
  ``{"schema_version": 1, "projects": [{id, name, color, notes, created_at, updated_at}]}``；
- **脚本只存 ``project_id``**（信封字段，不进 ``data``）：移动脚本 = 改一个字段，文件不动，
  子脚本引用（按 script id）不受影响；``data`` 仍是可导出/导入的脚本本体，导入的脚本默认未归类；
- ``project_id`` 缺失 / null / 指向已不存在的项目 → 「未归类」；
- 注册表缺失或损坏 = 空列表 + 告警，不崩溃、不自动覆盖（与脚本文件「跳过 + 告警」同口径）；
- 不做嵌套：项目之间平级，按名称排序。

依赖方向：本模块导入 script_service（删除项目时迁移成员）；script_service 只在函数内延迟导入
本模块（校验 project_id 是否存在），避免循环导入。
"""

from __future__ import annotations

import copy
import json
import os
import re
import uuid
from pathlib import Path
from typing import Any

from sqlalchemy.orm import Session

from .. import config
from ..errors import ApiError, not_found
from ..logs import logger
from ..models import now_iso
from . import script_service

PROJECTS_FILENAME = ".projects.json"
SCHEMA_VERSION = 1
PROJECT_ID_RE = re.compile(r"^p_[a-f0-9]{12}$")
# 复用前端 StatusTag 的 tone 色板；红色保留给失败语义，不用于项目。空串 = 前端按 id 自动配色。
PROJECT_COLORS: tuple[str, ...] = ("", "blue", "green", "violet", "amber", "cyan", "gray")
NAME_MAX_LENGTH = 80
NOTES_MAX_LENGTH = 2000
# API 里「未归类」的字面量（project_id 过滤 / 删除项目时的 move_to）。
UNASSIGNED = "none"

# path -> (mtime_ns, size, projects)；与脚本记录缓存同一思路：没改过的文件不重复解析。
_REGISTRY_CACHE: dict[str, tuple[int, int, list[dict[str, Any]]]] = {}


def forget_registry_cache() -> None:
    """清空注册表缓存（测试/工具绕过本模块直接改写 .projects.json 后调用）。"""
    _REGISTRY_CACHE.clear()


def projects_path() -> Path:
    return config.scripts_dir() / PROJECTS_FILENAME


# ---------------------------------------------------------------- 读写
def _read_registry() -> list[dict[str, Any]]:
    """原始项目列表（模块内共享，调用方不得修改；要改用 load_projects()/get_project 的副本）。"""
    path = projects_path()
    try:
        stat = path.stat()
    except OSError:
        _REGISTRY_CACHE.pop(str(path), None)
        return []
    key = (stat.st_mtime_ns, stat.st_size)
    cached = _REGISTRY_CACHE.get(str(path))
    if cached is not None and cached[0] == key[0] and cached[1] == key[1]:
        return cached[2]
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        logger.warning("ignore invalid projects file %s: %s", path, exc)
        return []
    items = raw.get("projects") if isinstance(raw, dict) else None
    projects = [
        item for item in (items if isinstance(items, list) else []) if isinstance(item, dict) and item.get("id")
    ]
    _REGISTRY_CACHE[str(path)] = (key[0], key[1], projects)
    return projects


def _write_registry(projects: list[dict[str, Any]]) -> None:
    path = projects_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {"schema_version": SCHEMA_VERSION, "projects": projects}
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)
    _REGISTRY_CACHE.pop(str(path), None)


# ---------------------------------------------------------------- 查询
def load_projects() -> list[dict[str, Any]]:
    """全部项目（按名称大小写不敏感排序，同名的按 id）。"""
    projects = copy.deepcopy(_read_registry())
    projects.sort(key=lambda item: (str(item.get("name") or "").casefold(), str(item.get("id") or "")))
    return projects


def known_project_ids() -> set[str]:
    return {str(item["id"]) for item in _read_registry()}


def get_project(project_id: str | None) -> dict[str, Any] | None:
    target = str(project_id or "").strip()
    if not target:
        return None
    for item in _read_registry():
        if str(item.get("id")) == target:
            return copy.deepcopy(item)
    return None


def project_view(project: dict[str, Any]) -> dict[str, Any]:
    """项目资源（API 形状）。"""
    return {
        "id": str(project["id"]),
        "name": str(project.get("name") or ""),
        "color": str(project.get("color") or ""),
        "notes": str(project.get("notes") or ""),
        "created_at": project.get("created_at"),
        "updated_at": project.get("updated_at"),
    }


# ---------------------------------------------------------------- 校验
def normalize_name(name: Any) -> str:
    text = str(name or "").strip()
    if not text:
        raise ApiError("INVALID_ARGUMENT", "project name must not be empty", {"field": "name"})
    if len(text) > NAME_MAX_LENGTH:
        raise ApiError(
            "INVALID_ARGUMENT",
            f"project name too long (max {NAME_MAX_LENGTH})",
            {"field": "name", "length": len(text)},
        )
    return text


def normalize_color(color: Any) -> str:
    text = str(color or "").strip()
    if text not in PROJECT_COLORS:
        raise ApiError(
            "INVALID_ARGUMENT",
            f"unknown project color: {text}",
            {"field": "color", "expected": list(PROJECT_COLORS)},
        )
    return text


def _ensure_unique_name(name: str, *, exclude_id: str | None = None) -> None:
    folded = name.casefold()
    for item in _read_registry():
        if exclude_id is not None and str(item.get("id")) == exclude_id:
            continue
        if str(item.get("name") or "").strip().casefold() == folded:
            raise ApiError("CONFLICT", f"项目名称已存在：{name}", {"field": "name", "name": name})


def normalize_notes(notes: Any) -> str:
    text = str(notes or "").strip()
    if len(text) > NOTES_MAX_LENGTH:
        raise ApiError(
            "INVALID_ARGUMENT",
            f"project notes too long (max {NOTES_MAX_LENGTH})",
            {"field": "notes", "length": len(text)},
        )
    return text


def require_project(project_id: str | None) -> dict[str, Any]:
    project = get_project(project_id)
    if project is None:
        raise not_found("project", project_id)
    return project


# ---------------------------------------------------------------- 写入
def create_project(name: Any, color: Any = "", notes: Any = "") -> dict[str, Any]:
    final_name = normalize_name(name)
    _ensure_unique_name(final_name)
    stamp = now_iso()
    project = {
        "id": f"p_{uuid.uuid4().hex[:12]}",
        "name": final_name,
        "color": normalize_color(color),
        "notes": normalize_notes(notes),
        "created_at": stamp,
        "updated_at": stamp,
    }
    projects = [copy.deepcopy(item) for item in _read_registry()]
    projects.append(project)
    _write_registry(projects)
    return project_view(project)


def update_project(
    project_id: str,
    *,
    name: Any = None,
    color: Any = None,
    notes: Any = None,
) -> dict[str, Any]:
    """改名 / 颜色 / 备注；传 None 的字段保持不变（color 允许显式传空串 = 自动配色）。"""
    current = require_project(project_id)
    projects = [copy.deepcopy(item) for item in _read_registry()]
    target = next((item for item in projects if str(item.get("id")) == current["id"]), None)
    if target is None:  # pragma: no cover - require_project 已保证存在
        raise not_found("project", project_id)
    if name is not None:
        final_name = normalize_name(name)
        if final_name != target.get("name"):
            _ensure_unique_name(final_name, exclude_id=current["id"])
        target["name"] = final_name
    if color is not None:
        target["color"] = normalize_color(color)
    if notes is not None:
        target["notes"] = normalize_notes(notes)
    target["updated_at"] = now_iso()
    _write_registry(projects)
    return project_view(target)


def delete_project(
    session: Session,
    project_id: str,
    *,
    move_to: str | None = None,
    move_given: bool = False,
) -> dict[str, Any]:
    """删除项目。项目非空且未给 ``move_to`` → 409；给了则把成员迁到目标项目（``none`` = 未归类）。

    迁移逐个原子改写脚本文件；单条失败不影响其他（汇总进 failed），项目本身照常删除。
    """
    project = require_project(project_id)
    members = script_service.script_ids_in_project(project["id"])
    if members and not move_given:
        raise ApiError(
            "CONFLICT",
            f"项目「{project['name']}」里还有 {len(members)} 个脚本，请先移走或指定 move_to",
            {"id": project["id"], "count": len(members)},
        )
    target: str | None = None
    text = str(move_to or "").strip()
    if move_given and text and text != UNASSIGNED:
        if text == project["id"]:
            raise ApiError(
                "INVALID_ARGUMENT",
                "move_to 不能是正在删除的项目",
                {"field": "move_to", "move_to": text},
            )
        require_project(text)
        target = text
    moved = 0
    failed: list[dict[str, Any]] = []
    if members:
        result = script_service.bulk_update_scripts(session, members, project_id=target)
        moved = int(result["updated"])
        failed = list(result["failed"])
    projects = [copy.deepcopy(item) for item in _read_registry() if str(item.get("id")) != project["id"]]
    _write_registry(projects)
    return {"ok": True, "id": project["id"], "moved": moved, "failed": failed}


__all__ = [
    "PROJECT_COLORS",
    "PROJECTS_FILENAME",
    "UNASSIGNED",
    "create_project",
    "delete_project",
    "forget_registry_cache",
    "get_project",
    "known_project_ids",
    "load_projects",
    "project_view",
    "projects_path",
    "require_project",
    "update_project",
]
