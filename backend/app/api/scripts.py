"""脚本 API（契约 §3 / §7.2）：CRUD、校验、复制、导入导出、快捷运行。

- 业务错误一律 `ApiError`（统一信封），不在端点里手搓 JSONResponse；
- 导入支持 multipart（file 字段）与 JSON body `{data}` 两种（契约 §7.2）；
- 快捷运行 `POST /api/scripts/{id}/run` 转调 be-runner 的 `app.api.runs.create_run`，
  引擎未就绪时按契约返回 503 并说明（不重复实现 runs.py 的占用/快照逻辑）。
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, Body, Depends, Query, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..api_schemas import (
    DuplicateRequest,
    ScriptBulkDeleteRequest,
    ScriptBulkUpdateRequest,
    ScriptCreateRequest,
    ScriptFacetsOut,
    ScriptListOut,
    ScriptOut,
    ScriptTrashListOut,
    ScriptUpdateRequest,
    ScriptValidateRequest,
)
from ..db import session_scope
from ..deps import get_db
from ..errors import ApiError
from ..logs import logger
from ..models import Run
from ..services import script_service

router = APIRouter(prefix="/api/scripts", tags=["scripts"])


class ScriptRunRequest(BaseModel):
    """快捷运行请求体（§7.2 `{serial,...}`；等价于 POST /api/runs 的子集）。"""

    serial: str | None = None
    variables: dict[str, str] = Field(default_factory=dict)
    debug: dict[str, Any] | None = None


class RestoreFromRunRequest(BaseModel):
    run_id: int


# ---------------------------------------------------------------- 查询
@router.get("", response_model=ScriptListOut)
def list_scripts(
    query: str | None = None,
    origin_recording_id: str | None = None,
    source: str | None = Query(None),
    result: str | None = Query(None),
    sort: str = Query("updated_desc"),
    project_id: str | None = Query(None),
    enabled: str = Query("all"),
    limit: int = Query(50, ge=1, le=500),
    offset: int = Query(0, ge=0),
    session: Session = Depends(get_db),
) -> dict[str, Any]:
    """脚本列表：筛选与排序都在服务端、分页之前生效（契约 §7.2）。

    project_id=none → 未归类；enabled=true/false（默认 all）；选择器类调用方应传 enabled=true。
    """
    return script_service.list_scripts(
        session,
        query=query,
        limit=limit,
        offset=offset,
        origin_recording_id=origin_recording_id,
        source=source,
        result=result,
        sort=sort,
        project_id=project_id,
        enabled=enabled,
    )


@router.get("/facets", response_model=ScriptFacetsOut)
def script_facets(
    query: str | None = None,
    origin_recording_id: str | None = None,
    source: str | None = Query(None),
    result: str | None = Query(None),
    project_id: str | None = Query(None),
    enabled: str = Query("all"),
    session: Session = Depends(get_db),
) -> dict[str, Any]:
    """筛选 chip 的计数：每个维度在「其他筛选生效、不限本维度」的集合上计数。"""
    return script_service.script_facets(
        session,
        query=query,
        origin_recording_id=origin_recording_id,
        source=source,
        result=result,
        project_id=project_id,
        enabled=enabled,
    )


@router.get("/trash", response_model=ScriptTrashListOut)
def list_trash(
    limit: int = Query(50, ge=1, le=500),
    offset: int = Query(0, ge=0),
    session: Session = Depends(get_db),
) -> dict[str, Any]:
    """回收站列表（30 天内可恢复；过期项在读取时自动清理）。"""
    return script_service.list_trash(session, limit=limit, offset=offset)


@router.post("/trash/empty")
def empty_trash(session: Session = Depends(get_db)) -> dict[str, Any]:
    """清空回收站；被 active 脚本引用的条目跳过并返回 failed。"""
    return script_service.empty_trash(session)


@router.get("/{script_id}", response_model=ScriptOut)
def get_script(script_id: str, session: Session = Depends(get_db)) -> dict[str, Any]:
    return script_service.get_script(session, script_id)


# ---------------------------------------------------------------- 写入
@router.post("/restore-from-run")
def restore_from_run(
    payload: RestoreFromRunRequest, session: Session = Depends(get_db)
) -> dict[str, Any]:
    """从运行快照恢复丢失的脚本文件（保留原 script_id，供历史运行继续打开）。"""
    run = session.get(Run, int(payload.run_id))
    if run is None:
        raise ApiError("NOT_FOUND", f"run {payload.run_id} not found", {"id": payload.run_id})
    script_id = str(run.script_id or "").strip()
    if not script_id:
        raise ApiError("INVALID_ARGUMENT", "run has no script_id", {"id": payload.run_id})
    if script_service.exists(script_id) or script_service.trash_exists(script_id):
        raise ApiError(
            "CONFLICT",
            "script already exists (active or in trash)",
            {"id": script_id},
        )
    snapshot = run.script_snapshot if isinstance(run.script_snapshot, dict) else None
    if not snapshot or not snapshot.get("steps"):
        raise ApiError("INVALID_ARGUMENT", "run has no usable script snapshot", {"id": payload.run_id})
    record = script_service.create_script_record(
        session,
        snapshot,
        name=str(run.script_name or snapshot.get("name") or script_id),
        source="restored",
        script_id=script_id,
        created_at=run.created_at,
    )
    logger.info("script restored from run snapshot: %s <- run %s", script_id, payload.run_id)
    return record


@router.post("")
def create_script(payload: ScriptCreateRequest, session: Session = Depends(get_db)) -> dict[str, Any]:
    return script_service.create_script(
        session,
        name=payload.name,
        notes=payload.notes,
        data=payload.data,
        source="manual",
        project_id=payload.project_id,
    )


@router.put("/{script_id}")
def update_script(
    script_id: str, payload: ScriptUpdateRequest, session: Session = Depends(get_db)
) -> dict[str, Any]:
    """更新脚本：name/notes/data 是内容修改；project_id/enabled/disabled_reason 是元数据修改。

    元数据字段按「是否显式传入」判断：没传 = 不改；显式传 null / "" = 未归类。
    """
    metadata = {
        key: getattr(payload, key)
        for key in ("project_id", "enabled", "disabled_reason")
        if key in payload.model_fields_set
    }
    return script_service.update_script(
        session,
        script_id,
        name=payload.name,
        notes=payload.notes,
        data=payload.data,
        **metadata,
    )


@router.post("/bulk-update")
def bulk_update_scripts(
    payload: ScriptBulkUpdateRequest, session: Session = Depends(get_db)
) -> dict[str, Any]:
    """批量改归属 / 启停：去重、至少一个字段、单条失败不影响其他条。"""
    fields = {
        key: getattr(payload, key)
        for key in ("project_id", "enabled", "disabled_reason")
        if key in payload.model_fields_set
    }
    return script_service.bulk_update_scripts(session, payload.ids, **fields)


@router.post("/{script_id}/restore")
def restore_script(script_id: str, session: Session = Depends(get_db)) -> dict[str, Any]:
    """从回收站恢复脚本（保留原 id）。"""
    return script_service.restore_script(session, script_id)


@router.delete("/{script_id}/purge")
def purge_script(script_id: str, session: Session = Depends(get_db)) -> dict[str, Any]:
    """永久删除回收站里的脚本；仍被引用 → 409。"""
    return script_service.purge_script(session, script_id)


@router.delete("/{script_id}")
def delete_script(script_id: str, session: Session = Depends(get_db)) -> dict[str, Any]:
    """软删除：移入回收站，30 天内可恢复（不再直接删文件）。"""
    return script_service.delete_script(session, script_id)


@router.post("/bulk-delete")
def bulk_delete_scripts(payload: ScriptBulkDeleteRequest) -> dict[str, Any]:
    """批量删除脚本：去重、空列表 400、单条失败不影响其他条。"""
    ids = list(dict.fromkeys(str(script_id) for script_id in payload.ids))
    if not ids:
        raise ApiError("INVALID_ARGUMENT", "ids must not be empty", {"ids": []})
    deleted = 0
    failed: list[dict[str, Any]] = []
    for script_id in ids:
        try:
            with session_scope() as session:
                script_service.delete_script(session, script_id, ignore_references=set(ids))
        except ApiError as exc:
            failed.append({"id": script_id, "code": exc.code, "message": exc.message})
        except Exception as exc:  # noqa: BLE001 - 单条失败不能中断整批
            logger.exception("bulk delete script failed: %s", script_id)
            failed.append(
                {"id": script_id, "code": "INTERNAL", "message": f"{type(exc).__name__}: {exc}"}
            )
        else:
            deleted += 1
    return {"deleted": deleted, "failed": failed}


@router.post("/{script_id}/duplicate")
def duplicate_script(
    script_id: str,
    payload: DuplicateRequest | None = Body(default=None),
    session: Session = Depends(get_db),
) -> dict[str, Any]:
    name = payload.name if payload is not None else None
    return script_service.duplicate_script(session, script_id, name=name)


# ---------------------------------------------------------------- 校验 / 导入导出
@router.post("/validate")
def validate_script(payload: ScriptValidateRequest, session: Session = Depends(get_db)) -> dict[str, Any]:
    """结构 + 语义校验：返回 {valid, errors, warnings}（不写库）。"""
    return script_service.validate_data(session, payload.data)


def _safe_filename(name: str) -> str:
    cleaned = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "_", (name or "").strip()).strip(" .")
    cleaned = cleaned.replace(" ", "_")[:80]
    return cleaned or "script"


@router.get("/{script_id}/export")
def export_script(script_id: str, session: Session = Depends(get_db)) -> Response:
    exported = script_service.export_script(session, script_id)
    payload = json.dumps(exported["data"], ensure_ascii=False, indent=2).encode("utf-8")
    filename = f"{_safe_filename(str(exported['name']))}.json"
    ascii_name = filename.encode("ascii", "ignore").decode("ascii") or "script.json"
    disposition = f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(filename)}"
    return Response(
        content=payload,
        media_type="application/json",
        headers={"Content-Disposition": disposition},
    )


def _parse_import_json(raw: bytes) -> dict[str, Any]:
    try:
        data = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ApiError("VALIDATION_ERROR", f"invalid script json: {exc}", {"errors": []}) from exc
    if not isinstance(data, dict):
        raise ApiError("INVALID_ARGUMENT", "imported script must be a JSON object")
    return data


async def _read_import_payload(request: Request) -> tuple[dict[str, Any], str | None, str | None]:
    content_type = (request.headers.get("content-type") or "").lower()
    if "multipart/form-data" in content_type or "x-www-form-urlencoded" in content_type:
        try:
            form = await request.form()
        except Exception as exc:
            raise ApiError("INVALID_ARGUMENT", f"invalid multipart body: {exc}") from exc
        upload = form.get("file") or form.get("data")
        if upload is None:
            raise ApiError("INVALID_ARGUMENT", "multipart import requires a 'file' field")
        raw = await upload.read() if hasattr(upload, "read") else str(upload).encode("utf-8")
        name = form.get("name")
        notes = form.get("notes")
        data = _parse_import_json(raw)
        return data, (str(name) if name else None), (str(notes) if notes else None)
    raw = await request.body()
    if not raw:
        raise ApiError("INVALID_ARGUMENT", "import requires a JSON body or a multipart file")
    body = _parse_import_json(raw)
    if isinstance(body.get("data"), dict):
        name = body.get("name")
        notes = body.get("notes")
        return body["data"], (str(name) if name else None), (str(notes) if notes else None)
    return body, None, None


@router.post("/import")
async def import_script(request: Request, session: Session = Depends(get_db)) -> dict[str, Any]:
    """导入脚本：multipart 文件（field=file）或 JSON body `{data}`。"""
    data, name, notes = await _read_import_payload(request)
    return script_service.import_script(session, data, name=name, notes=notes)


# ---------------------------------------------------------------- 快捷运行
def _runner_create_run() -> Callable[..., dict[str, Any]] | None:
    """探测 be-runner 的普通函数 `app.api.runs.create_run`（不依赖 FastAPI Depends）。"""
    try:
        from ..runner import engine  # noqa: F401,PLC0415 - 仅探测引擎是否就绪
    except ImportError as exc:
        logger.info("runner engine not available yet: %s", exc)
        return None
    except Exception as exc:  # 引擎半成品/缺依赖
        logger.warning("runner engine failed to import: %s", exc)
        return None
    try:
        from . import runs as runs_api  # noqa: PLC0415 - be-runner 模块
    except ImportError as exc:
        logger.warning("app.api.runs not available yet: %s", exc)
        return None
    creator = getattr(runs_api, "create_run", None)
    return creator if callable(creator) else None


@router.post("/{script_id}/run")
def run_script(
    script_id: str,
    payload: ScriptRunRequest | None = Body(default=None),
    session: Session = Depends(get_db),
) -> dict[str, Any]:
    """快捷运行 = POST /api/runs（脚本存在性 -> runner create_run -> 返回 run 资源）。"""
    script_service.get_script(session, script_id)  # 不存在 -> NOT_FOUND
    creator = _runner_create_run()
    if creator is None:
        raise ApiError(
            "INTERNAL",
            "run engine is not available yet (app.runner.engine missing); use POST /api/runs once backend runner lands",
            {"reason": "runner_not_ready", "script_id": script_id},
            status_code=503,
        )
    body = payload or ScriptRunRequest()
    result = creator(
        script_id,
        serial=body.serial,
        variables=body.variables or None,
        debug=body.debug,
    )
    return result if isinstance(result, dict) else {"ok": True, "result": result}


__all__ = ["ScriptRunRequest", "router"]
