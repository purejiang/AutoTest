"""设置 / 健康检查 / 维护 API（契约 §7.6、§11，另有 §7.5 的 maintenance 汇总口径）。

- `GET/PUT/DELETE /api/settings*` 只操作 DB 层，effective 由 config 三级合并计算；
- `GET /api/health`：db 可写 + adb 路径/版本/在线设备数 + data_dir；
- `GET /api/maintenance/stats`、`POST /api/maintenance/cleanup`：按 retention.days 清理旧 run 与
  artifacts 文件（支持 dry_run，只删 data_dir 内的文件，绝不越界删除）；
- `/api/reports` 归 be-report，本文件不注册。
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, Depends
from sqlalchemy import delete, func, select, text
from sqlalchemy.orm import Session

from .. import __version__, config, db, models
from ..api_schemas import (
    CleanupRequest,
    MaintenanceCleanupSelectedRequest,
    MaintenanceOrphansRequest,
    SettingsOut,
    SettingsUpdateRequest,
)
from ..build_info import build_info
from ..deps import get_db
from ..errors import ApiError
from ..logs import get_file_handler, logger
from ..run_status import ACTIVE_RUN_STATUSES
from ..services import script_service, settings_service

router = APIRouter(prefix="/api", tags=["settings"])



# ---------------------------------------------------------------- 设置
@router.get("/settings", response_model=SettingsOut)
def get_settings() -> dict[str, Any]:
    """{effective, sources, schema}（三级合并结果）。"""
    return settings_service.response()


@router.put("/settings", response_model=SettingsOut)
def update_settings(
    payload: SettingsUpdateRequest, session: Session = Depends(get_db)
) -> dict[str, Any]:
    """values 中 null 表示删除该 key 的 DB 覆盖。"""
    return settings_service.update(session, payload.values)


@router.delete("/settings/{key}", response_model=SettingsOut)
def delete_setting(key: str, session: Session = Depends(get_db)) -> dict[str, Any]:
    return settings_service.delete(session, key)


@router.post("/settings/reset", response_model=SettingsOut)
def reset_settings(session: Session = Depends(get_db)) -> dict[str, Any]:
    return settings_service.reset(session)


@router.post("/settings/reload", response_model=SettingsOut)
def reload_settings() -> dict[str, Any]:
    """重新读取 config.json（手改文件后不用重启；启动项改动会进 restart_required）。"""
    return settings_service.reload()


@router.get("/settings/scrcpy/options")
def scrcpy_options() -> dict[str, Any]:
    """镜像参数白名单 + 当前 effective 值（渲染表单用）。"""
    return settings_service.scrcpy_options()


# ---------------------------------------------------------------- 健康检查
def _db_health() -> tuple[str, str | None]:
    try:
        with db.get_engine().connect() as conn:
            conn.execute(text("CREATE TABLE IF NOT EXISTS _autotest_health_probe (x INTEGER)"))
            conn.rollback()
        return "ok", None
    except Exception as exc:
        logger.warning("db health check failed", exc_info=True)
        return "error", str(exc)


def _data_dir_writable() -> tuple[bool, str | None]:
    try:
        directory = config.data_dir()
        probe = directory / ".write_probe"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink(missing_ok=True)
        return True, None
    except OSError as exc:
        return False, str(exc)


def _adb_health() -> dict[str, Any]:
    info: dict[str, Any] = {"path": config.find_adb(), "version": "", "devices": 0}
    try:
        from ..android import adb  # noqa: PLC0415 - be-driver 模块可能尚未落地
    except ImportError:
        info["error"] = "adb module is not available yet"
        return info
    try:
        info["path"] = adb.adb_path() or info["path"]
        result = adb.run_adb(["version"], timeout_s=10)
        output = f"{result.stdout or ''}{result.stderr or ''}".strip()
        info["version"] = output.splitlines()[0].strip() if output else ""
        devices = adb.list_devices() or []
        info["devices"] = len([d for d in devices if str(d.get("state") or "").lower() == "device"])
    except Exception as exc:
        logger.warning("adb health check failed", exc_info=True)
        info["error"] = str(exc)
    return info


@router.get("/health")
def health() -> dict[str, Any]:
    db_state, db_error = _db_health()
    writable, write_error = _data_dir_writable()
    payload: dict[str, Any] = {
        "status": "ok" if db_state == "ok" and writable else "degraded",
        "version": __version__,
        "build": build_info(),
        "db": db_state,
        "adb": _adb_health(),
        "data_dir": str(config.data_dir()),
        "scripts_dir": str(config.scripts_dir()),
        "config_file": str(config.config_file_path()),
    }
    if db_error:
        payload["db_error"] = db_error
    if not writable:
        payload["data_dir_writable"] = False
        if write_error:
            payload["data_dir_error"] = write_error
    return payload


# ---------------------------------------------------------------- 维护
def _db_size() -> int:
    path = config.db_path()
    total = 0
    for candidate in (path, Path(f"{path}-wal"), Path(f"{path}-shm")):
        try:
            if candidate.exists():
                total += candidate.stat().st_size
        except OSError:
            continue
    return total


def _sqlite_space(session: Session) -> tuple[int, int]:
    """返回 (main db 有效字节, freelist 可回收字节)；不含 WAL。"""
    page_count = int(session.execute(text("PRAGMA page_count")).scalar() or 0)
    freelist = int(session.execute(text("PRAGMA freelist_count")).scalar() or 0)
    page_size = int(session.execute(text("PRAGMA page_size")).scalar() or 0)
    free = max(0, freelist * page_size)
    live = max(0, (page_count - freelist) * page_size)
    return live, free


def _dir_size(directory: Path) -> int:
    total = 0
    if not directory.exists():
        return 0
    for child in directory.rglob("*"):
        try:
            if child.is_file():
                total += child.stat().st_size
        except OSError:
            continue
    return total


def _size_of(path: Path) -> int:
    try:
        return int(path.stat().st_size) if path.is_file() else 0
    except OSError:
        return 0


def _log_files(data_dir: Path) -> list[Path]:
    return [path for path in sorted(data_dir.glob("autotest.log*")) if path.is_file()]


@router.get("/maintenance/stats")
def maintenance_stats(session: Session = Depends(get_db)) -> dict[str, Any]:
    """存储统计：按「科目」返回实际磁盘占用（数据库/产物/报告/诊断/日志/脚本）。"""
    runs = int(session.execute(select(func.count()).select_from(models.Run)).scalar_one())
    artifacts = int(session.execute(select(func.count()).select_from(models.Artifact)).scalar_one())
    oldest = session.execute(select(func.min(models.Run.created_at))).scalar_one()
    data_dir = config.data_dir()
    scripts_dir = config.scripts_dir()
    trash_dir = scripts_dir / ".trash"
    _, db_free_bytes = _sqlite_space(session)
    db_size = _db_size()
    artifacts_size = _dir_size(config.artifacts_dir())
    reports_size = _dir_size(data_dir / "reports")
    diag_size = _dir_size(data_dir / "diag")
    log_size = sum(_size_of(path) for path in _log_files(data_dir))
    scripts_size = _dir_size(scripts_dir)
    trash_size = _dir_size(trash_dir)
    data_dir_size = _dir_size(data_dir)
    # data_dir 里未归类的部分（配置、变量、产物/报告/诊断/日志之外的杂项）
    other_size = max(0, data_dir_size - db_size - artifacts_size - reports_size - diag_size - log_size)
    return {
        # 数据库：db + -wal + -shm 的实际文件大小（运行记录体积按磁盘占用展示）
        "db_size": db_size,
        "db_free_bytes": db_free_bytes,
        "artifacts_size": artifacts_size,
        "reports_size": reports_size,
        "diag_size": diag_size,
        "log_size": log_size,
        "other_size": other_size,
        "data_dir_size": data_dir_size,
        "scripts_dir_size": scripts_size,
        "trash_scripts_size": trash_size,
        "trash_scripts": len(list(trash_dir.glob("*.json"))) if trash_dir.is_dir() else 0,
        "runs": runs,
        "artifacts": artifacts,
        "oldest_run_at": oldest,
        "retention_days": int(config.get("retention.days") or 30),
    }


def _artifact_path(value: str, data_root: Path) -> Path | None:
    """只允许删除 data_dir 内的产物文件（防误删用户其它数据）。"""
    try:
        path = Path(str(value))
        if not path.is_absolute():
            path = data_root / path
        resolved = path.resolve()
        if not resolved.is_relative_to(data_root):
            logger.warning("skip artifact outside data dir: %s", resolved)
            return None
        return resolved
    except OSError:
        return None


def _cleanup_file(value: str, data_root: Path, dry_run: bool) -> tuple[int, bool]:
    """返回 (大小, 是否命中文件)；dry_run 时不删除但返回潜在释放字节。"""
    resolved = _artifact_path(value, data_root)
    if resolved is None or not resolved.is_file():
        return 0, False
    try:
        size = int(resolved.stat().st_size)
    except OSError:
        return 0, False
    if not dry_run:
        try:
            resolved.unlink(missing_ok=True)
        except OSError:
            logger.warning("failed to delete artifact file: %s", resolved, exc_info=True)
            return 0, False
    return size, True


def _run_expired_cleanup(session: Session, days: int, dry_run: bool) -> dict[str, Any]:
    """按保留天数清理旧 run + artifacts + reports；dry_run=true 只统计。"""
    cutoff = (datetime.now(UTC) - timedelta(days=days)).isoformat(timespec="milliseconds")
    runs = (
        session.execute(
            select(models.Run).where(
                models.Run.created_at < cutoff,
                models.Run.status.notin_(ACTIVE_RUN_STATUSES),
            )
        )
        .scalars()
        .all()
    )
    run_ids = [run.id for run in runs]
    data_root = config.data_dir().resolve()
    artifacts_matched = 0
    reports_matched = 0
    files_deleted = 0
    freed_bytes = 0
    if run_ids:
        artifacts = (
            session.execute(select(models.Artifact).where(models.Artifact.run_id.in_(run_ids)))
            .scalars()
            .all()
        )
        artifacts_matched = len(artifacts)
        for artifact in artifacts:
            size, hit = _cleanup_file(artifact.path, data_root, dry_run)
            if hit:
                files_deleted += 1
                freed_bytes += size
        reports = (
            session.execute(select(models.Report).where(models.Report.run_id.in_(run_ids)))
            .scalars()
            .all()
        )
        reports_matched = len(reports)
        for report in reports:
            size, hit = _cleanup_file(report.path, data_root, dry_run)
            if hit:
                files_deleted += 1
                freed_bytes += size
        if not dry_run:
            session.execute(delete(models.Artifact).where(models.Artifact.run_id.in_(run_ids)))
            session.execute(delete(models.Report).where(models.Report.run_id.in_(run_ids)))
            session.execute(delete(models.StepResult).where(models.StepResult.run_id.in_(run_ids)))
            session.execute(delete(models.RunEvent).where(models.RunEvent.run_id.in_(run_ids)))
            session.execute(delete(models.Run).where(models.Run.id.in_(run_ids)))
            session.flush()
    return {
        "dry_run": dry_run,
        "retention_days": days,
        "cutoff": cutoff,
        "runs_matched": len(run_ids),
        "runs_deleted": 0 if dry_run else len(run_ids),
        "artifacts_matched": artifacts_matched,
        "artifacts_deleted": 0 if dry_run else artifacts_matched,
        "reports_matched": reports_matched,
        "reports_deleted": 0 if dry_run else reports_matched,
        "files_deleted": files_deleted,
        "freed_bytes": freed_bytes,
    }


@router.post("/maintenance/cleanup")
def maintenance_cleanup(
    payload: CleanupRequest | None = Body(default=None),
    session: Session = Depends(get_db),
) -> dict[str, Any]:
    """按 retention.days 清理旧 run + artifacts 文件；dry_run=true 只统计。"""
    request = payload or CleanupRequest()
    days = int(request.retention_days or config.get("retention.days") or 30)
    return _run_expired_cleanup(session, days, bool(request.dry_run))


# ---------------------------------------------------------------- 无主文件 / 日志 / 回收站 / 数据库整理
def _safe_unlink(path: Path, root: Path) -> int:
    """只删 root 内的文件；返回删除的字节数（0 = 未命中/越界/失败）。"""
    try:
        resolved = path.resolve()
        if not resolved.is_relative_to(root.resolve()) or not resolved.is_file():
            return 0
        size = resolved.stat().st_size
        resolved.unlink()
        return size
    except OSError:
        logger.warning("failed to unlink %s", path, exc_info=True)
        return 0


def _run_orphan_cleanup(session: Session, dry_run: bool) -> dict[str, Any]:
    """清理 DB 已无引用的报告 / 产物文件（历史删除运行记录遗留的孤儿文件）。"""
    reports_root = config.reports_dir().resolve()
    artifacts_root = config.artifacts_dir().resolve()

    run_ids = {int(item) for item in session.execute(select(models.Run.id)).scalars().all()}
    report_rows = session.execute(select(models.Report)).scalars().all()
    referenced_reports = {str(Path(str(row.path)).resolve()) for row in report_rows if row.path}
    orphan_report_rows = [row for row in report_rows if int(row.run_id) not in run_ids]
    orphan_report_files = [
        path
        for path in reports_root.rglob("*")
        if path.is_file() and str(path.resolve()) not in referenced_reports
    ]

    artifact_rows = session.execute(select(models.Artifact)).scalars().all()
    referenced_artifacts = {str(Path(str(row.path)).resolve()) for row in artifact_rows if row.path}
    orphan_artifact_files = [
        path
        for path in artifacts_root.rglob("*")
        if path.is_file() and str(path.resolve()) not in referenced_artifacts
    ]
    broken_artifact_rows = [row for row in artifact_rows if not Path(str(row.path)).is_file()]

    report_meta = [(path, _size_of(path)) for path in orphan_report_files]
    artifact_meta = [(path, _size_of(path)) for path in orphan_artifact_files]
    report_sample = [
        {"name": path.name, "path": str(path), "size": size} for path, size in report_meta[:10]
    ]
    artifact_sample = [
        {"name": path.name, "path": str(path), "size": size} for path, size in artifact_meta[:10]
    ]
    freed = 0
    if not dry_run:
        for path in orphan_report_files:
            freed += _safe_unlink(path, reports_root)
        for path in orphan_artifact_files:
            freed += _safe_unlink(path, artifacts_root)
        if orphan_report_rows:
            session.execute(
                delete(models.Report).where(
                    models.Report.id.in_([row.id for row in orphan_report_rows])
                )
            )
        if broken_artifact_rows:
            session.execute(
                delete(models.Artifact).where(
                    models.Artifact.id.in_([row.id for row in broken_artifact_rows])
                )
            )
        session.flush()
    else:
        freed = sum(size for _, size in report_meta + artifact_meta)

    return {
        "dry_run": dry_run,
        "report_files": len(report_meta),
        "report_bytes": sum(size for _, size in report_meta),
        "report_rows": len(orphan_report_rows),
        "artifact_files": len(artifact_meta),
        "artifact_bytes": sum(size for _, size in artifact_meta),
        "artifact_rows": len(broken_artifact_rows),
        "freed_bytes": freed,
        "items": {"reports": report_sample, "artifacts": artifact_sample},
    }


@router.post("/maintenance/orphans")
def maintenance_orphans(
    payload: MaintenanceOrphansRequest | None = Body(default=None),
    session: Session = Depends(get_db),
) -> dict[str, Any]:
    """清理 DB 已无引用的报告 / 产物文件（dry_run 只统计）。"""
    request = payload or MaintenanceOrphansRequest()
    return _run_orphan_cleanup(session, bool(request.dry_run))


def _vacuum_database() -> dict[str, Any]:
    before = _db_size()
    engine = db.get_engine()
    try:
        with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
            conn.exec_driver_sql("PRAGMA wal_checkpoint(TRUNCATE)")
            conn.exec_driver_sql("VACUUM")
            conn.exec_driver_sql("PRAGMA wal_checkpoint(TRUNCATE)")
    except Exception as exc:  # noqa: BLE001 - SQLite busy/locked 时明确提示重试
        logger.exception("database vacuum failed")
        raise ApiError("CONFLICT", f"数据库正忙，整理失败：{exc}", {}) from exc
    after = _db_size()
    return {
        "before_bytes": before,
        "after_bytes": after,
        "freed_bytes": max(0, before - after),
    }


@router.post("/maintenance/vacuum")
def maintenance_vacuum() -> dict[str, Any]:
    """整理数据库：checkpoint WAL + VACUUM 回收空闲页（危险操作，前端二次确认）。"""
    return _vacuum_database()


def _cleanup_diag_logs(dry_run: bool) -> dict[str, Any]:
    """镜像诊断日志（data_dir/diag/*.jsonl）：清理后不影响运行记录。"""
    directory = config.data_dir() / "diag"
    files = [path for path in directory.rglob("*") if path.is_file()] if directory.is_dir() else []
    total = sum(_size_of(path) for path in files)
    freed = 0
    if not dry_run:
        root = config.data_dir().resolve()
        for path in files:
            freed += _safe_unlink(path, root)
    else:
        freed = total
    return {"files": len(files), "freed_bytes": freed, "estimated_bytes": total}


def _cleanup_runtime_log(dry_run: bool) -> dict[str, Any]:
    """运行日志（autotest.log + 轮转备份）：轮转一次并清掉旧备份。"""
    data_dir = config.data_dir()
    files = _log_files(data_dir)
    total = sum(_size_of(path) for path in files)
    if dry_run:
        return {"files": len(files), "freed_bytes": total, "estimated_bytes": total}
    handler = get_file_handler()
    try:
        if handler is not None:
            handler.doRollover()  # 当前文件轮转为 .1，打开新文件
    except Exception:  # noqa: BLE001 - 轮转失败退回直接截断
        logger.warning("log rollover failed", exc_info=True)
    for path in _log_files(data_dir):
        if path.name != "autotest.log":
            try:
                path.unlink()
            except OSError:
                logger.warning("failed to remove rotated log %s", path)
    if handler is None:
        try:
            (data_dir / "autotest.log").write_text("", encoding="utf-8")
        except OSError:
            logger.warning("failed to truncate runtime log")
    after = sum(_size_of(path) for path in _log_files(data_dir))
    return {"files": len(files), "freed_bytes": max(0, total - after), "estimated_bytes": total}


def _cleanup_script_trash(session: Session, dry_run: bool) -> dict[str, Any]:
    """脚本回收站：永久删除全部条目（被引用/占用跳过并返回 failed）。"""
    trash_dir = config.scripts_dir() / ".trash"
    before = _dir_size(trash_dir)
    if dry_run:
        count = len(list(trash_dir.glob("*.json"))) if trash_dir.is_dir() else 0
        return {"scripts": count, "freed_bytes": before, "estimated_bytes": before, "failed": []}
    result = script_service.empty_trash(session)
    after = _dir_size(trash_dir)
    return {
        "scripts": int(result.get("purged") or 0),
        "freed_bytes": max(0, before - after),
        "estimated_bytes": before,
        "failed": list(result.get("failed") or []),
    }


CLEANUP_SELECTED_ITEMS = (
    "expired_runs",
    "orphan_files",
    "diag_logs",
    "runtime_log",
    "script_trash",
    "vacuum",
)


@router.post("/maintenance/cleanup-selected")
def maintenance_cleanup_selected(
    payload: MaintenanceCleanupSelectedRequest,
    session: Session = Depends(get_db),
) -> dict[str, Any]:
    """多选一键清理：items 可多选，逐项执行/估算，单项失败不影响其他项。"""
    items = list(dict.fromkeys(str(item) for item in payload.items))
    dry_run = bool(payload.dry_run)
    days = int(payload.retention_days or config.get("retention.days") or 30)
    results: list[dict[str, Any]] = []
    failed: list[dict[str, Any]] = []
    total_freed = 0
    for item in items:
        if item not in CLEANUP_SELECTED_ITEMS:
            failed.append({"item": item, "code": "INVALID_ARGUMENT", "message": "未知清理科目"})
            continue
        try:
            if item == "expired_runs":
                detail = _run_expired_cleanup(session, days, dry_run)
                freed = int(detail.get("freed_bytes") or 0)
                if not dry_run:
                    detail["estimated_bytes"] = freed
            elif item == "orphan_files":
                detail = _run_orphan_cleanup(session, dry_run)
                freed = int(detail.get("freed_bytes") or 0)
                if not dry_run:
                    detail["estimated_bytes"] = freed
            elif item == "diag_logs":
                detail = _cleanup_diag_logs(dry_run)
                freed = int(detail.get("freed_bytes") or 0)
            elif item == "runtime_log":
                detail = _cleanup_runtime_log(dry_run)
                freed = int(detail.get("freed_bytes") or 0)
            elif item == "script_trash":
                detail = _cleanup_script_trash(session, dry_run)
                freed = int(detail.get("freed_bytes") or 0)
            else:  # vacuum
                if dry_run:
                    _, free_bytes = _sqlite_space(session)
                    wal_bytes = sum(
                        _size_of(Path(f"{config.db_path()}-{suffix}")) for suffix in ("wal", "shm")
                    )
                    detail = {
                        "before_bytes": _db_size(),
                        "after_bytes": _db_size(),
                        "freed_bytes": free_bytes + wal_bytes,
                        "estimated_bytes": free_bytes + wal_bytes,
                    }
                else:
                    detail = _vacuum_database()
                freed = int(detail.get("freed_bytes") or 0)
            results.append(
                {
                    "item": item,
                    "ok": True,
                    "freed_bytes": freed,
                    "detail": detail,
                }
            )
            total_freed += freed
        except ApiError as exc:
            failed.append({"item": item, "code": exc.code, "message": exc.message})
        except Exception as exc:  # noqa: BLE001 - 单项失败不中断整批
            logger.exception("cleanup selected item failed: %s", item)
            failed.append(
                {"item": item, "code": "INTERNAL", "message": f"{type(exc).__name__}: {exc}"}
            )
    return {
        "dry_run": dry_run,
        "retention_days": days,
        "items": results,
        "failed": failed,
        "freed_bytes": total_freed,
        "estimated_bytes": 0 if not dry_run else total_freed,
    }


__all__ = ["router"]
