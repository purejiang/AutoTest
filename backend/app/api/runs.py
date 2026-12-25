"""运行 REST 端点（契约 §7.3）。

对外额外暴露一个**普通函数** `create_run()`（不依赖 FastAPI Depends），供 be-core 的
`POST /api/scripts/{id}/run` 快捷运行直接复用，保证快照/占用/录制冲突逻辑只有一份。
"""

from __future__ import annotations

import shutil
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, Query
from sqlalchemy import delete, func, select, update

from .. import config
from ..api_schemas import (
    RunBulkDeleteRequest,
    RunCaptureOut,
    RunCreateRequest,
    RunDebugRequest,
    RunDetailOut,
    RunListOut,
    RunRangeStatsOut,
)
from ..capture import collector
from ..db import session_scope
from ..errors import ApiError
from ..events import RunEventBus
from ..logs import logger
from ..models import Artifact, Report, Run, RunEvent, StepResult, now_iso
from ..run_status import ACTIVE_RUN_STATUSES, TERMINAL_RUN_STATUSES
from ..runner import controls, engine
from ..schemas import validate_script
from ..services import run_preflight, script_service, variable_service
from ..variables import missing_required_variables, resolve_variables

router = APIRouter(prefix="/api/runs", tags=["runs"])


# ================================================================ 普通函数入口
def create_run(
    script_id: str,
    serial: str | None = None,
    variables: dict[str, Any] | None = None,
    debug: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """创建并启动一次运行，返回 Run 资源 dict（GET /api/runs/{id} 的简洁形状）。

    步骤：脚本存在性/结构校验 → 录制冲突 409 → serial 解析 → Run 行(queued+快照) →
    acquire(serial, "run", str(run.id))（冲突 409 DEVICE_BUSY）→ engine.start_run。
    """
    script = _load_script(script_id)
    # 禁用的脚本不可运行（契约 §7.3）：在结构校验、占用设备之前就拦下，不创建 Run。
    if script.get("enabled") is False:
        reason = str(script.get("disabled_reason") or "")
        raise ApiError(
            "VALIDATION_ERROR",
            f"脚本已禁用，无法启动运行：{script['name'] or script_id}"
            + (f"（{reason}）" if reason else ""),
            {
                "reason": "script_disabled",
                "script_id": script_id,
                "disabled_reason": reason,
            },
        )
    validation = validate_script(script["data"])
    if not validation.get("valid"):
        raise ApiError(
            "VALIDATION_ERROR",
            f"script validation failed: {script_id}",
            {"errors": validation.get("errors", [])},
        )
    missing_sub_scripts = script_service.missing_sub_script_references(script_id)
    if missing_sub_scripts:
        detail = "、".join(
            f"{item['script_name']}（节点 {item['step_id']} → {item['missing_script_id']}）"
            for item in missing_sub_scripts[:5]
        )
        more = f" 等 {len(missing_sub_scripts)} 处" if len(missing_sub_scripts) > 5 else ""
        raise ApiError(
            "VALIDATION_ERROR",
            f"子脚本不存在，无法启动运行：{detail}{more}",
            {"missing_sub_scripts": missing_sub_scripts},
        )
    # 启用的 sub_script 节点引用了已禁用的脚本：运行会执行一段被淘汰/暂缓的流程，启动前拦下。
    disabled_sub_scripts = script_service.disabled_sub_script_references(script_id)
    if disabled_sub_scripts:
        detail = "、".join(
            f"{item['disabled_script_name']}（节点 {item['step_id']}）"
            for item in disabled_sub_scripts[:5]
        )
        more = f" 等 {len(disabled_sub_scripts)} 处" if len(disabled_sub_scripts) > 5 else ""
        hint = "；请先启用子脚本，或把节点改指向其他脚本"
        raise ApiError(
            "VALIDATION_ERROR",
            f"子脚本已禁用，无法启动运行：{detail}{more}{hint}",
            {"disabled_sub_scripts": disabled_sub_scripts},
        )
    # 主脚本的 variables 就是本次运行的固定参数表：请求只能改值，不能临时加变量。
    raw_defaults = script["data"].get("variables") if isinstance(script["data"], dict) else None
    declared: dict[str, str] = {}
    if isinstance(raw_defaults, dict):
        declared = {str(key): str(value) for key, value in raw_defaults.items()}
    raw_required = (
        script["data"].get("required_variables") if isinstance(script["data"], dict) else None
    )
    required_names = [str(name) for name in raw_required] if isinstance(raw_required, list) else []
    overrides = {str(key): str(value) for key, value in (variables or {}).items()}
    unknown = sorted(set(overrides) - set(declared))
    if unknown:
        raise ApiError(
            "VALIDATION_ERROR",
            f"以下变量未在脚本中声明：{'、'.join(unknown)}；请先到脚本设置里添加",
            {"unknown_variables": unknown, "declared_variables": sorted(declared)},
        )
    merged_variables = {**declared, **overrides}
    # 根变量是参数表值的外层引用源；不自动进入参数表，也不会被节点直接看到。
    root_variables = variable_service.load_root_variables()
    resolved_variables, cycle, unresolved = resolve_variables(merged_variables, root_variables)
    if cycle:
        detail = f"变量循环引用：{' → '.join(cycle)}；变量值不能引用自己"
        root_same_name = len(cycle) >= 2 and cycle[0] == cycle[1] and cycle[0] in root_variables
        if root_same_name:
            detail += f"。根变量「{cycle[0]}」与脚本变量同名，建议给根变量加 root. 前缀换名"
        raise ApiError(
            "VALIDATION_ERROR",
            detail,
            {"cycle": cycle, "variables": merged_variables, "root_same_name": root_same_name},
        )
    if unresolved:
        pairs = "、".join(f"{item['name']} → {item['ref']}" for item in unresolved[:8])
        more = f" 等 {len(unresolved)} 处" if len(unresolved) > 8 else ""
        raise ApiError(
            "VALIDATION_ERROR",
            f"变量值引用了不存在的变量：{pairs}{more}；请先补充根变量或修正变量值",
            {"unresolved": unresolved, "variables": merged_variables},
        )
    missing_required = missing_required_variables(required_names, resolved_variables)
    if missing_required:
        raise ApiError(
            "VALIDATION_ERROR",
            f"以下必填参数为空：{'、'.join(missing_required)}；请在运行参数里填写后再开始",
            {"missing_required": missing_required, "variables": merged_variables},
        )
    sub_script_required = run_preflight.missing_required_in_sub_scripts(
        script["data"],
        resolved_variables,
    )
    if sub_script_required:
        first = sub_script_required[0]
        more = (
            f" 等 {len(sub_script_required)} 处"
            if len(sub_script_required) > 1
            else ""
        )
        raise ApiError(
            "VALIDATION_ERROR",
            f"{run_preflight.format_issue(first)}{more}；请填写或修正子脚本映射后再开始",
            {"missing_sub_script_required": sub_script_required},
        )

    resolved_serial = _resolve_serial(serial)
    if _is_recording(resolved_serial):
        raise ApiError(
            "CONFLICT",
            f"device {resolved_serial} is recording",
            {"serial": resolved_serial},
        )
    snapshot = dict(script["data"])
    run_id = _insert_run(
        script_id=script_id,
        script_name=str(snapshot.get("name") or script["name"]),
        snapshot=snapshot,
        serial=resolved_serial,
        variables=dict(resolved_variables),
        debug=dict(debug or {}),
    )
    try:
        engine.acquire(resolved_serial, "run", str(run_id))
    except ApiError:
        _delete_run_rows(run_id)
        raise
    except Exception as exc:  # 占用接口异常统一映射为 DEVICE_BUSY
        _delete_run_rows(run_id)
        raise ApiError(
            "DEVICE_BUSY",
            f"device busy: {resolved_serial}",
            {"serial": resolved_serial, "reason": str(exc)},
        ) from exc
    try:
        engine.start_run(run_id)
    except Exception as exc:  # pragma: no cover - 线程池关闭等极端情况
        try:
            engine.release(resolved_serial, "run", str(run_id))
        finally:
            _delete_run_rows(run_id)
        raise ApiError(
            "INTERNAL",
            "run created but failed to start",
            {"run_id": run_id, "reason": str(exc)},
        ) from exc
    created = get_run(run_id) if _run_exists(run_id) else None
    if created is None:  # pragma: no cover - 极端情况下 run 行被并发删除
        raise ApiError("INTERNAL", "run created but not readable", {"run_id": run_id})
    return created


def create_run_from_request(payload: RunCreateRequest) -> dict[str, Any]:
    debug = payload.debug.model_dump() if payload.debug is not None else None
    return create_run(
        script_id=payload.script_id,
        serial=payload.serial,
        variables=dict(payload.variables or {}),
        debug=debug,
    )


# ================================================================ 端点
@router.post("", response_model=RunDetailOut)
def create_run_endpoint(payload: RunCreateRequest) -> dict[str, Any]:
    return create_run_from_request(payload)


@router.get("", response_model=RunListOut)
def list_runs(
    status: str | None = None,
    script_id: str | None = None,
    limit: int = Query(50, ge=1, le=500),
    offset: int = Query(0, ge=0),
) -> dict[str, Any]:
    with session_scope() as session:
        stmt = select(Run)
        count_stmt = select(func.count()).select_from(Run)
        if status:
            stmt = stmt.where(Run.status == status)
            count_stmt = count_stmt.where(Run.status == status)
        if script_id:
            stmt = stmt.where(Run.script_id == script_id)
            count_stmt = count_stmt.where(Run.script_id == script_id)
        stmt = stmt.order_by(Run.id.desc()).limit(int(limit)).offset(int(offset))
        rows = session.execute(stmt).scalars().all()
        total = session.execute(count_stmt).scalar() or 0
        return {"items": [_run_dict(row) for row in rows], "total": int(total)}


@router.get("/active")
def get_active_run(serial: str | None = None) -> dict[str, Any]:
    """当前活跃运行（queued/running/paused/stopping）；刷新控制台时恢复监控用。

    会顺手跳过并收尾历史僵尸：引擎已经结束（ended_at 已写、不在内存活跃表）但 DB 状态
    还被控制接口写成活跃态。这类运行不能返回给前端，否则每次进控制台都会恢复出一个
    关不掉的旧监控（且不是最近一次运行）。
    """
    with session_scope() as session:
        stmt = (
            select(Run)
            .where(Run.status.in_(ACTIVE_RUN_STATUSES))
            .order_by(Run.id.desc())
            .limit(5)
        )
        if serial:
            stmt = stmt.where(Run.device_serial == str(serial))
        candidates = list(session.execute(stmt).scalars().all())
    for run in candidates:
        if run.ended_at is not None and not engine.is_active(int(run.id)):
            _finalize_orphan_run(
                int(run.id),
                "interrupted",
                code="ORPHAN_RUN",
                message="运行已结束但状态未收尾；已自动标记为中断。",
            )
            continue
        return {"run": _run_dict(run)}
    return {"run": None}


@router.get("/stats", response_model=RunRangeStatsOut)
def run_stats(
    since: str = Query(...),
    until: str = Query(...),
) -> dict[str, Any]:
    """[since, until) 区间内的运行聚合：执行脚本数 / 成功率 / 平均耗时。

    时间按 COALESCE(started_at, created_at) 归属；已结束口径以 run_status.TERMINAL_RUN_STATUSES 为准，
    成功率 = succeeded / finished，平均耗时只统计能取到 duration_ms 的已结束运行。
    """
    start_iso = _normalize_iso_bound(since, "since")
    end_iso = _normalize_iso_bound(until, "until")
    if end_iso <= start_iso:
        raise ApiError(
            "INVALID_ARGUMENT",
            "until must be after since",
            {"since": since, "until": until},
        )
    with session_scope() as session:
        rows = (
            session.execute(
                select(Run)
                .where(func.coalesce(Run.started_at, Run.created_at) >= start_iso)
                .where(func.coalesce(Run.started_at, Run.created_at) < end_iso)
            )
            .scalars()
            .all()
        )
    finished = [row for row in rows if str(row.status or "") in TERMINAL_RUN_STATUSES]
    succeeded = sum(1 for row in finished if row.status == "succeeded")
    scripts = {str(row.script_id or row.script_name or f"run:{row.id}") for row in rows}
    durations = [
        value for row in finished if (value := _run_duration_ms(row)) is not None
    ]
    return {
        "since": start_iso,
        "until": end_iso,
        "runs": len(rows),
        "scripts": len(scripts),
        "finished": len(finished),
        "succeeded": succeeded,
        "success_rate": round(succeeded / len(finished) * 100, 1) if finished else None,
        "average_duration_ms": round(sum(durations) / len(durations)) if durations else None,
    }


@router.get("/{run_id}", response_model=RunDetailOut)
def get_run(run_id: int) -> dict[str, Any]:
    with session_scope() as session:
        run = session.get(Run, int(run_id))
        if run is None:
            raise ApiError("NOT_FOUND", f"run not found: {run_id}", {"run_id": run_id})
        steps = (
            session.execute(
                select(StepResult)
                .where(StepResult.run_id == int(run_id))
                .order_by(StepResult.id)
            )
            .scalars()
            .all()
        )
        artifacts = (
            session.execute(
                select(Artifact).where(Artifact.run_id == int(run_id)).order_by(Artifact.id)
            )
            .scalars()
            .all()
        )
        detail = _run_dict(run)
        detail["script_missing"] = bool(run.script_id) and not script_service.exists(run.script_id)
        return {
            **detail,
            "steps": [_step_dict(row) for row in steps],
            "artifacts": [_artifact_dict(row) for row in artifacts],
        }


@router.delete("/{run_id}")
def delete_run(run_id: int) -> dict[str, Any]:
    run = _get_run_or_404(run_id)
    run_id = int(run_id)
    status = str(run["status"])
    # 运行中删除会让引擎继续写孤儿 step/event，并可能删掉正在写入的产物目录；
    # 只允许终态或“没有活跃 future 的 stopping 僵尸”。
    if status in {"queued", "running", "paused"}:
        raise ApiError(
            "CONFLICT",
            f"run {run_id} is {status}; stop it and wait for a terminal status before deleting",
            {"id": run_id, "status": status},
        )
    if status == "stopping" and engine.is_active(run_id):
        raise ApiError(
            "CONFLICT",
            f"run {run_id} is still executing; wait for stopped before deleting",
            {"id": run_id, "status": status},
        )
    if status == "stopping":
        try:
            controls.request_stop(run_id)
        except ApiError:
            pass
    with session_scope() as session:
        artifacts = (
            session.execute(select(Artifact).where(Artifact.run_id == int(run_id)))
            .scalars()
            .all()
        )
        paths = [str(row.path) for row in artifacts]
        # 运行级报告（reports 表）也要随运行删除：行 + reports_dir 下 zip 一起清，
        # 否则「删运行记录、清运行记录」会留下无主报告文件占 disk（只清 data_dir 内文件）。
        reports = (
            session.execute(select(Report).where(Report.run_id == int(run_id)))
            .scalars()
            .all()
        )
        report_paths = [str(row.path) for row in reports]
        session.execute(delete(Report).where(Report.run_id == int(run_id)))
        session.execute(delete(Artifact).where(Artifact.run_id == int(run_id)))
        session.execute(delete(StepResult).where(StepResult.run_id == int(run_id)))
        session.execute(delete(RunEvent).where(RunEvent.run_id == int(run_id)))
        session.execute(delete(Run).where(Run.id == int(run_id)))
    for path in paths:
        _unlink_artifact(path)
    for path in report_paths:
        _unlink_report(path)
    run_dir = config.artifacts_dir() / f"run_{int(run_id)}"
    if run_dir.is_dir():
        shutil.rmtree(run_dir, ignore_errors=True)
    serial = str(run.get("device_serial") or "")
    if serial:
        try:
            engine.release(serial, "run", str(run_id))
        except Exception:  # pragma: no cover - 释放失败不能阻止删除
            logger.exception("failed to release device %s for deleted run %s", serial, run_id)
    RunEventBus.drop_subscribers(run_id)
    controls.cleanup(run_id)
    return {"deleted": True, "run_id": int(run_id)}


@router.post("/bulk-delete")
def bulk_delete_runs(payload: RunBulkDeleteRequest) -> dict[str, Any]:
    """批量删除终态运行：去重、空列表 400、进行中不自动 stop（CONFLICT）。"""
    ids = list(dict.fromkeys(int(run_id) for run_id in payload.ids))
    if not ids:
        raise ApiError("INVALID_ARGUMENT", "ids must not be empty", {"ids": []})
    deleted = 0
    failed: list[dict[str, Any]] = []
    for run_id in ids:
        try:
            run = _get_run_or_404(run_id)
            if run["status"] not in TERMINAL_RUN_STATUSES and run["status"] != "stopping":
                raise ApiError(
                    "CONFLICT",
                    f"run {run_id} is {run['status']}, only terminal/stopping runs can be deleted",
                    {"id": run_id, "status": run["status"]},
                )
            delete_run(run_id)
        except ApiError as exc:
            failed.append({"id": run_id, "code": exc.code, "message": exc.message})
        except Exception as exc:  # noqa: BLE001 - 单条失败不能中断整批
            logger.exception("bulk delete run failed: %s", run_id)
            failed.append(
                {"id": run_id, "code": "INTERNAL", "message": f"{type(exc).__name__}: {exc}"}
            )
        else:
            deleted += 1
    return {"deleted": deleted, "failed": failed}


@router.get("/{run_id}/events")
def list_run_events(
    run_id: int,
    since_seq: int = Query(0, ge=0),
    limit: int = Query(1000, ge=1, le=2000),
) -> dict[str, Any]:
    _get_run_or_404(run_id)
    items = RunEventBus.replay(run_id, since_seq, limit=limit)
    return {
        "items": items,
        "total": len(items),
        "last_seq": RunEventBus.last_seq(run_id),
    }


@router.get("/{run_id}/capture", response_model=RunCaptureOut)
def get_run_capture(run_id: int) -> dict[str, Any]:
    """运行四通道采集状态：运行中实时，结束后取最近摘要/artifact，不触发采集。"""
    _get_run_or_404(run_id)
    return collector.status(int(run_id))


# ---------------------------------------------------------------- 控制
@router.post("/{run_id}/pause")
def pause_run(run_id: int) -> dict[str, Any]:
    _get_run_or_404(run_id)
    state = controls.request_pause(run_id)
    if state is None:
        raise ApiError("CONFLICT", "run is not active", {"run_id": int(run_id)})
    _set_status(run_id, "paused")
    return state


@router.post("/{run_id}/resume-check")
def resume_check(run_id: int, payload: dict[str, Any] | None = Body(default=None)) -> dict[str, Any]:
    run = _get_run_or_404(run_id)
    _reject_cold_resume(payload)
    state = controls.run_control_state(run_id)
    if run["status"] != "paused" or state is None or not state.get("paused"):
        raise ApiError(
            "CONFLICT",
            "run is not paused",
            {"run_id": int(run_id), "status": run["status"]},
        )
    device_alive = False
    foreground: dict[str, Any] | None = None
    try:
        driver = engine.get_driver(run["device_serial"])
        device_alive = bool(driver.alive())
        foreground = driver.current_app()
    except Exception:
        device_alive = False

    current_step_id = state.get("current_step_id") or run.get("current_step_id")
    current_step = _snapshot_step(run_id, current_step_id)
    rerun_safety = str((current_step or {}).get("rerun_safety") or "safe")
    destructive = current_step is not None and rerun_safety in ("destructive", "stateful")
    warnings: list[str] = list(state.get("resume_warnings") or [])
    if not device_alive:
        warnings.append("设备已离线，恢复后可能失败")
    if destructive:
        warnings.append(
            f"当前节点 {current_step_id} 有副作用（{rerun_safety}），热恢复可能重复执行"
        )
    return {
        "run_id": int(run_id),
        "status": run["status"],
        "resume_kind": "hot",
        "can_resume": True,
        "device_alive": device_alive,
        "foreground_snapshot": foreground,
        "destructive_current_node": destructive,
        "current_step_id": current_step_id,
        "warnings": warnings,
    }


@router.post("/{run_id}/resume")
def resume_run(run_id: int, payload: dict[str, Any] | None = Body(default=None)) -> dict[str, Any]:
    _get_run_or_404(run_id)
    _reject_cold_resume(payload)
    state = controls.request_resume(run_id)
    if state is None:
        raise ApiError("CONFLICT", "run is not active", {"run_id": int(run_id)})
    _set_status(run_id, "running")
    return {
        **state,
        "run_id": int(run_id),
        "warnings": list(state.get("resume_warnings") or []),
    }


def _finalize_orphan_run(
    run_id: int,
    status: str = "stopped",
    *,
    code: str = "BACKEND_RESTARTED",
    message: str = "后端重启，运行已中断；已按停止处理。",
) -> dict[str, Any] | None:
    """没有内存控制块但 DB 仍是活跃状态的僵尸运行：直接落终态。

    典型场景：后端热重载/重启后，paused 运行还在 DB，但引擎线程和 controls 已经没了，
    stop/resume 都找不到控制块；这里允许 stop 把它收尾，避免用户卡住。
    """
    with session_scope() as session:
        run = session.get(Run, int(run_id))
        if run is None:
            return None
        run.status = status
        run.ended_at = now_iso()
        run.error = {"code": code, "message": message}
        return {"run_id": int(run_id), "status": status}


@router.post("/{run_id}/stop")
def stop_run(run_id: int) -> dict[str, Any]:
    run = _get_run_or_404(run_id)
    state = controls.request_stop(run_id)
    if state is None:
        # queued 尚无控制块是正常启动窗口，仍走冲突；只有已经进入 paused/running/stopping
        # 却没有控制块的僵尸运行才允许 stop 直接收尾。
        if run["status"] not in ("paused", "running", "stopping"):
            raise ApiError("CONFLICT", "run is not active", {"run_id": int(run_id)})
        finalized = _finalize_orphan_run(run_id)
        if finalized is None:
            raise ApiError("NOT_FOUND", f"run not found: {run_id}", {"run_id": int(run_id)})
        return finalized
    final_status = _set_status(run_id, "stopping")
    return {**state, "run_id": int(run_id), "status": final_status}


@router.post("/{run_id}/debug")
def debug_run(run_id: int, payload: RunDebugRequest) -> dict[str, Any]:
    run = _get_run_or_404(run_id)
    if payload.action == "run_from":
        if not payload.step_id:
            raise ApiError("INVALID_ARGUMENT", "run_from requires step_id", {})
        if _snapshot_step(run_id, payload.step_id) is None:
            raise ApiError(
                "INVALID_ARGUMENT",
                f"step not found in run snapshot: {payload.step_id}",
                {"step_id": payload.step_id},
            )
    state = controls.request_debug(run_id, payload.action, payload.step_id)
    if state is None:
        raise ApiError("CONFLICT", "run is not active", {"run_id": int(run_id)})
    if payload.action == "run_from" and run["status"] == "paused":
        _set_status(run_id, "running")
    return state


# ================================================================ 内部工具
def _normalize_iso_bound(value: str, field: str) -> str:
    """解析查询时间并归一成 models.now_iso() 的 UTC 毫秒格式（便于 SQL 字符串比较）。"""
    text = str(value or "").strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError as exc:
        raise ApiError(
            "INVALID_ARGUMENT",
            f"invalid {field} datetime: {value}",
            {field: value},
        ) from exc
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed.astimezone(UTC).isoformat(timespec="milliseconds")


def _run_duration_ms(run: Run) -> int | None:
    summary = run.summary if isinstance(run.summary, dict) else {}
    value = summary.get("duration_ms")
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return max(0, int(round(value)))
    if not run.started_at or not run.ended_at:
        return None
    try:
        start = _normalize_iso_bound(run.started_at, "started_at")
        end = _normalize_iso_bound(run.ended_at, "ended_at")
        start_dt = datetime.fromisoformat(start)
        end_dt = datetime.fromisoformat(end)
    except ApiError:
        return None
    return max(0, int(round((end_dt - start_dt).total_seconds() * 1000)))


def _load_script(script_id: str) -> dict[str, Any]:
    try:
        record = script_service.read_record(str(script_id))
    except ApiError:
        raise ApiError(
            "NOT_FOUND", f"script not found: {script_id}", {"script_id": script_id}
        ) from None
    enabled = script_service.record_enabled(record)
    return {
        "id": str(record["id"]),
        "name": str(record.get("name") or ""),
        "data": dict(record.get("data") or {}),
        "enabled": enabled,
        "disabled_reason": "" if enabled else str(record.get("disabled_reason") or ""),
    }


def _resolve_serial(serial: str | None) -> str:
    text = str(serial).strip() if serial is not None else ""
    if text and text.lower() != "auto":
        return text
    try:
        driver = engine.get_driver(None)
    except ApiError:
        raise
    except Exception as exc:
        raise ApiError(
            "DEVICE_UNAVAILABLE", f"failed to resolve device: {exc}", {"serial": serial}
        ) from exc
    resolved = getattr(driver, "serial", None)
    if not resolved:
        raise ApiError("DEVICE_UNAVAILABLE", "no online device", {"serial": serial})
    return str(resolved)


def _is_recording(serial: str) -> bool:
    try:
        from ..recorder.hooks import is_recording
    except Exception:  # be-report 尚未落地
        return False
    try:
        return bool(is_recording(serial))
    except Exception:  # pragma: no cover - 录制模块异常不影响运行创建
        return False


def _insert_run(
    script_id: str,
    script_name: str,
    snapshot: dict[str, Any],
    serial: str,
    variables: dict[str, Any],
    debug: dict[str, Any],
) -> int:
    with session_scope() as session:
        run = Run(
            script_id=script_id,
            script_name=script_name,
            script_snapshot=snapshot,
            device_serial=serial,
            variables=dict(variables),
            debug=dict(debug),
            status="queued",
            step_index=0,
            total_steps=len(snapshot.get("steps") or []),
        )
        session.add(run)
        session.flush()
        return int(run.id)


def _delete_run_rows(run_id: int) -> None:
    with session_scope() as session:
        session.execute(delete(Run).where(Run.id == int(run_id)))
    from ..report import query as report_query

    report_query.invalidate(run_id)


def _run_exists(run_id: int) -> bool:
    with session_scope() as session:
        return session.get(Run, int(run_id)) is not None


def _get_run_or_404(run_id: int) -> dict[str, Any]:
    with session_scope() as session:
        run = session.get(Run, int(run_id))
        if run is None:
            raise ApiError("NOT_FOUND", f"run not found: {run_id}", {"run_id": int(run_id)})
        return _run_dict(run)


def _set_status(run_id: int, status: str) -> str:
    """把**活跃**运行的状态改成 status（原子条件更新），返回改后的实际状态。

    控制接口和引擎收尾存在竞争：引擎可能刚写完终态（ended_at 已落），随后这里再无条件
    覆盖成 paused/running/stopping，就会留下「有结束时间却永远活跃」的僵尸运行；
    /api/runs/active 每次都会把它当活跃运行返回，前端进控制台就弹出关不掉的旧监控。
    条件更新保证不覆盖终态（终态不可回退）。
    """
    rid = int(run_id)
    with session_scope() as session:
        session.execute(
            update(Run)
            .where(Run.id == rid, Run.status.in_(ACTIVE_RUN_STATUSES))
            .values(status=status)
            .execution_options(synchronize_session=False)
        )
    with session_scope() as session:
        run = session.get(Run, rid)
        return str(run.status) if run is not None else status


def _snapshot_step(run_id: int, step_id: str | None) -> dict[str, Any] | None:
    if not step_id:
        return None
    with session_scope() as session:
        run = session.get(Run, int(run_id))
        if run is None or not run.script_snapshot:
            return None
        for step in run.script_snapshot.get("steps") or []:
            if step.get("id") == step_id:
                return dict(step)
    return None


def _reject_cold_resume(payload: dict[str, Any] | None) -> None:
    body = payload or {}
    resume_kind = str(body.get("resume_kind") or "hot")
    if resume_kind != "hot":
        raise ApiError(
            "UNSUPPORTED",
            "cold resume is not supported in v1",
            {"resume_kind": resume_kind},
        )


def _unlink_report(path: str) -> None:
    """只删 data_dir 内的报告文件（防越界）。"""
    try:
        target = Path(path)
        root = config.reports_dir().resolve()
        resolved = target.resolve()
        if not resolved.is_relative_to(root):
            logger.warning("skip report outside reports dir: %s", resolved)
            return
        if resolved.is_file():
            resolved.unlink()
    except OSError:
        logger.warning("failed to remove report file: %s", path)


def _unlink_artifact(path: str) -> None:
    try:
        target = Path(path)
        artifacts_root = config.artifacts_dir().resolve()
        resolved = target.resolve()
        if not resolved.is_relative_to(artifacts_root):
            logger.warning("skip artifact outside artifacts dir: %s", resolved)
            return
        if resolved.is_file():
            resolved.unlink()
    except OSError:
        logger.warning("failed to remove artifact file: %s", path)


def _variables_of(run: Run) -> tuple[dict[str, str], dict[str, str]]:
    """返回 (本次运行参数, 生效 effective_variables)。

    当前版本起新运行的 ``variables`` 是创建时**完全解析后的固定参数表**（根变量已解析）；
    旧运行仍是“本次请求覆盖项”。``effective_variables`` 统一为“脚本快照默认 + variables”，
    新运行因此等于参数表，旧运行保持历史语义。
    """
    snapshot = run.script_snapshot if isinstance(run.script_snapshot, dict) else {}
    raw_defaults = snapshot.get("variables")
    defaults: dict[str, str] = {}
    if isinstance(raw_defaults, dict):
        defaults = {str(key): str(value) for key, value in raw_defaults.items()}
    overrides = {str(key): str(value) for key, value in (run.variables or {}).items()}
    return overrides, {**defaults, **overrides}


def _run_dict(run: Run) -> dict[str, Any]:
    overrides, effective = _variables_of(run)
    return {
        "id": int(run.id),
        "script_id": run.script_id,
        "script_name": run.script_name,
        "device_serial": run.device_serial,
        "status": run.status,
        "started_at": run.started_at,
        "ended_at": run.ended_at,
        "current_step_id": run.current_step_id,
        "step_index": run.step_index,
        "total_steps": run.total_steps,
        "error": run.error,
        "summary": run.summary,
        "created_at": run.created_at,
        "debug": run.debug,
        "variables": overrides,
        "effective_variables": effective,
    }


def _step_dict(row: StepResult) -> dict[str, Any]:
    return {
        "id": int(row.id),
        "run_id": int(row.run_id),
        "step_id": row.step_id,
        "step_name": row.step_name,
        "step_type": row.step_type,
        "step_index": row.step_index,
        "status": row.status,
        "attempts": row.attempts,
        "started_at": row.started_at,
        "ended_at": row.ended_at,
        "duration_ms": row.duration_ms,
        "error": row.error,
        "output": row.output,
    }


def _artifact_dict(row: Artifact) -> dict[str, Any]:
    return {
        "id": int(row.id),
        "run_id": row.run_id,
        "step_result_id": row.step_result_id,
        "kind": row.kind,
        "name": row.name,
        "path": row.path,
        "url": config.artifact_url(row.path),
        "size": row.size,
        "created_at": row.created_at,
    }
