"""脚本服务（契约 §3 / §7.2）：文件化 CRUD + 校验 + 复制 + 导入导出。

- **脚本的真实存储是 JSON 文件**：`<scripts_dir>/<id>.json`，默认 `~/.autotest/scripts`；
  文件名就是 id，文件内容是 `{id,name,notes,source,origin_recording_id,schema_version,
  created_at,updated_at,data}`（`data` 就是契约里的脚本 JSON）；
- 数据库不再存脚本，只存运行记录（runs/step_results/...）；旧版 scripts 表由
  `migrate_db_scripts_to_files()` 一次性迁移；
- 写文件用「临时文件 + os.replace」原子替换；脚本 JSON 的唯一格式仍由 `app.schemas.ScriptData`
  定义，写入前一律 `schemas.validate_script()`（id 唯一、goto 目标等），失败抛 VALIDATION_ERROR；
- 文件名只允许 `[A-Za-z0-9_-]{1,64}`（防路径穿越）。
"""

from __future__ import annotations

import copy
import json
import os
import re
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from .. import config, db, schemas
from ..android.resource_id import normalize_target_resource_ids
from ..errors import ApiError, not_found
from ..logs import logger
from ..models import Recording, Run, Script, now_iso

MAX_LIMIT = 500
_SUFFIX = ".json"
_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")

# ---------------------------------------------------------------- 回收站
# 软删除 = 把脚本文件移动到 <scripts_dir>/.trash/<id>.json，记录 _deleted_at；
# 30 天后由 purge_expired_trash() 真正删除。恢复时同 id 移回 active 目录。
TRASH_DIRNAME = ".trash"
TRASH_RETENTION_DAYS = 30
_DELETED_AT_KEY = "_deleted_at"



# ---------------------------------------------------------------- 文件存储
def _script_path(script_id: str) -> Path:
    sid = str(script_id)
    if not _ID_RE.match(sid):
        raise not_found("script", script_id)
    return config.scripts_dir() / f"{sid}{_SUFFIX}"


def _read_record(path: Path) -> dict[str, Any] | None:
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        logger.warning("skip invalid script file %s: %s", path, exc)
        return None
    if not isinstance(raw, dict) or not raw.get("id"):
        logger.warning("skip script file without id: %s", path)
        return None
    # 读取时规范化旧脚本的完整 resource-id（宿主包前缀不进入元素身份）。
    # 不立刻回写文件；用户下次保存时自然落盘为本地 ID。
    normalize_target_resource_ids(raw.get("data"))
    return raw


def _atomic_write_json(path: Path, record: dict[str, Any]) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(record, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)
    return path


def _write_record(record: dict[str, Any]) -> Path:
    return _atomic_write_json(_script_path(str(record["id"])), record)


def _records() -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    for path in sorted(config.scripts_dir().glob(f"*{_SUFFIX}")):
        record = _read_record(path)
        if record is not None:
            records.append(record)
    return records


def _record_sort_key(record: dict[str, Any]) -> tuple[str, str, str]:
    return (
        str(record.get("updated_at") or ""),
        str(record.get("created_at") or ""),
        str(record.get("id") or ""),
    )


def _record_to_dict(record: dict[str, Any], last_run: dict[str, Any] | None = None) -> dict[str, Any]:
    data = record.get("data") or {}
    return {
        "id": str(record["id"]),
        "name": str(record.get("name") or ""),
        "notes": str(record.get("notes") or ""),
        "source": str(record.get("source") or "manual"),
        "origin_recording_id": record.get("origin_recording_id"),
        "schema_version": int(record.get("schema_version") or 1),
        "data": data,
        "step_count": step_count(data),
        "created_at": record.get("created_at"),
        "updated_at": record.get("updated_at"),
        "last_run": last_run,
    }


def exists(script_id: str) -> bool:
    try:
        return _script_path(script_id).is_file()
    except ApiError:
        return False


# ---------------------------------------------------------------- 回收站实现
def _trash_dir() -> Path:
    return config.scripts_dir() / TRASH_DIRNAME


def _trash_path(script_id: str) -> Path:
    sid = str(script_id)
    if not _ID_RE.match(sid):
        raise not_found("script", script_id)
    return _trash_dir() / f"{sid}{_SUFFIX}"


def trash_exists(script_id: str) -> bool:
    try:
        return _trash_path(script_id).is_file()
    except ApiError:
        return False


def _read_trash_record(script_id: str) -> dict[str, Any] | None:
    path = _trash_path(script_id)
    if not path.is_file():
        return None
    return _read_record(path)


def _parse_iso(value: Any) -> datetime | None:
    text = str(value or "").strip()
    if not text:
        return None
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


def _trash_deleted_at(record: dict[str, Any], path: Path) -> str:
    raw = record.get(_DELETED_AT_KEY)
    if isinstance(raw, str) and raw.strip():
        return raw.strip()
    # 极端情况（手工拷进回收站）用文件 mtime 兜底，保证 30 天清理有基准。
    return datetime.fromtimestamp(path.stat().st_mtime, UTC).isoformat(timespec="milliseconds")


def _purge_at(deleted_at: str) -> str | None:
    parsed = _parse_iso(deleted_at)
    if parsed is None:
        return None
    return (parsed + timedelta(days=TRASH_RETENTION_DAYS)).isoformat(timespec="milliseconds")


def _trash_items() -> list[dict[str, Any]]:
    """回收站里的脚本（按删除时间倒序，带 deleted_at/purge_at）。"""
    entries: list[dict[str, Any]] = []
    directory = _trash_dir()
    if not directory.is_dir():
        return entries
    for path in sorted(directory.glob(f"*{_SUFFIX}")):
        record = _read_record(path)
        if record is None:
            continue
        deleted_at = _trash_deleted_at(record, path)
        item = _record_to_dict(record)
        item["deleted_at"] = deleted_at
        item["purge_at"] = _purge_at(deleted_at)
        entries.append(item)
    entries.sort(key=lambda item: str(item.get("deleted_at") or ""), reverse=True)
    return entries


def list_trash(session: Session, limit: int = 50, offset: int = 0) -> dict[str, Any]:
    """GET /api/scripts/trash：先清理过期的，再返回回收站列表。"""
    purge_expired_trash(session)
    limit = max(1, min(int(limit), MAX_LIMIT))
    offset = max(0, int(offset))
    entries = _trash_items()
    total = len(entries)
    page = entries[offset : offset + limit]
    last_runs = _last_runs(session, [str(item["id"]) for item in page])
    for item in page:
        item["last_run"] = last_runs.get(str(item["id"]))
    return {"items": page, "total": total, "retention_days": TRASH_RETENTION_DAYS}


def read_record(script_id: str) -> dict[str, Any]:
    path = _script_path(script_id)
    record = _read_record(path) if path.exists() else None
    if record is None:
        raise not_found("script", script_id)
    return record


def read_script_data(script_id: str) -> dict[str, Any]:
    """给运行/子脚本用：只要 data（不存在 -> NOT_FOUND）。"""
    data = read_record(script_id).get("data")
    if not isinstance(data, dict):
        raise not_found("script", script_id)
    return copy.deepcopy(data)


def script_names(script_ids: set[str]) -> dict[str, str]:
    """批量取脚本名（给录制列表展示软关联用）。"""
    names: dict[str, str] = {}
    for record in _records():
        sid = str(record.get("id"))
        if sid in script_ids:
            names[sid] = str(record.get("name") or "")
    return names


# ---------------------------------------------------------------- 工具
def step_count(data: Any) -> int:
    if not isinstance(data, dict):
        return 0
    steps = data.get("steps")
    return len(steps) if isinstance(steps, list) else 0


def known_script_ids(session: Session | None = None) -> set[str]:
    return {str(record["id"]) for record in _records()}


def validate_data(session: Session | None, data: Any) -> dict[str, Any]:
    """结构 + 语义校验；返回 {valid, errors[], warnings[]}（可直接 JSON 返回）。"""
    result = schemas.validate_script(data, known_script_ids=known_script_ids(session))
    return {
        "valid": bool(result.get("valid")),
        "errors": result.get("errors") or [],
        "warnings": result.get("warnings") or [],
    }


def _ensure_valid(session: Session | None, data: dict[str, Any]) -> dict[str, Any]:
    result = validate_data(session, data)
    if not result["valid"]:
        raise ApiError("VALIDATION_ERROR", "script validation failed", {"errors": result["errors"]})
    for warning in result["warnings"]:
        logger.info("script validation warning: %s", warning.get("message"))
    return result


def _last_run_payload(row: Any) -> dict[str, Any]:
    """脚本列表/详情里的“最近一次运行”摘要（不含 steps/events）。"""
    return {
        "id": int(row.id),
        "status": row.status,
        "started_at": row.started_at,
        "ended_at": row.ended_at,
        "created_at": row.created_at,
        "device_serial": row.device_serial or "",
        "error": row.error,
        "summary": row.summary or None,
    }


def _last_runs(session: Session, script_ids: list[str]) -> dict[str, dict[str, Any]]:
    """一次查询取多个脚本的最新 Run，避免列表 N+1。"""
    ids = [str(script_id) for script_id in script_ids if script_id]
    if not ids:
        return {}
    ranked = (
        select(
            Run.id,
            Run.script_id,
            Run.status,
            Run.started_at,
            Run.ended_at,
            Run.created_at,
            Run.device_serial,
            Run.error,
            Run.summary,
            func.row_number()
            .over(partition_by=Run.script_id, order_by=Run.id.desc())
            .label("rn"),
        )
        .where(Run.script_id.in_(ids))
        .subquery()
    )
    rows = session.execute(select(ranked).where(ranked.c.rn == 1)).all()
    return {str(row.script_id): _last_run_payload(row) for row in rows}


def _fold_legacy_retry_defaults(payload: dict[str, Any]) -> None:
    """把旧版 `defaults.retry` 折叠进 `settings.retry`，与 `ScriptData` 解析时保持一致。

    旧脚本可能只有 defaults.retry；编辑器只编辑 settings.retry。落盘前折叠，避免
    “脚本设置里没开、节点却继承了重试”的双源问题。settings.retry 已有值时以它为准。
    """
    defaults = payload.get("defaults")
    if not isinstance(defaults, dict):
        return
    legacy = defaults.get("retry")
    if legacy is None:
        return
    settings = payload.get("settings")
    if not isinstance(settings, dict):
        settings = {}
        payload["settings"] = settings
    if settings.get("retry") is None:
        settings["retry"] = copy.deepcopy(legacy)
    defaults["retry"] = None


def _normalize_payload(data: Any, *, name: str, notes: str | None = None) -> dict[str, Any]:
    if data is None:
        payload = schemas.empty_script(name or "未命名脚本")
    elif isinstance(data, dict):
        payload = copy.deepcopy(data)
    else:
        raise ApiError(
            "INVALID_ARGUMENT", "script data must be an object", {"type": type(data).__name__}
        )
    target_name = (name or "").strip() or str(payload.get("name") or "").strip() or "未命名脚本"
    payload["name"] = target_name
    if notes is not None and str(notes).strip():
        payload["notes"] = str(notes)
    payload.setdefault("notes", "")
    payload.setdefault("schema_version", 1)
    _fold_legacy_retry_defaults(payload)
    normalize_target_resource_ids(payload)
    return payload


def _new_id() -> str:
    return uuid.uuid4().hex


# ---------------------------------------------------------------- 查询
def list_scripts(
    session: Session,
    query: str | None = None,
    limit: int = 50,
    offset: int = 0,
    origin_recording_id: str | None = None,
) -> dict[str, Any]:
    """GET /api/scripts：name/notes 模糊匹配，items 带 step_count，total 为命中总数。

    origin_recording_id：只看某次录制生成的脚本（同一录制可多次生成多个脚本）。
    """
    limit = max(1, min(int(limit), MAX_LIMIT))
    offset = max(0, int(offset))
    text = (query or "").strip().casefold()
    records = _records()
    origin = str(origin_recording_id or "").strip()
    if origin:
        records = [
            record for record in records if str(record.get("origin_recording_id") or "") == origin
        ]
    if text:
        records = [
            record
            for record in records
            if text in str(record.get("name") or "").casefold()
            or text in str(record.get("notes") or "").casefold()
        ]
    records.sort(key=_record_sort_key, reverse=True)
    total = len(records)
    page = records[offset : offset + limit]
    last_runs = _last_runs(session, [str(record["id"]) for record in page])
    return {
        "items": [
            _record_to_dict(record, last_runs.get(str(record["id"])))
            for record in page
        ],
        "total": total,
    }


def get_script(session: Session, script_id: str) -> dict[str, Any]:
    record = read_record(script_id)
    return _record_to_dict(record, _last_runs(session, [str(record["id"])]).get(str(record["id"])))


def export_script(session: Session, script_id: str) -> dict[str, Any]:
    """导出脚本 JSON（唯一数据文件格式）；返回 {name, data}。"""
    record = read_record(script_id)
    return {
        "name": str(record.get("name") or ""),
        "data": copy.deepcopy(record.get("data") or {}),
    }


# ---------------------------------------------------------------- 写入
_DEFAULT_DELAY_KEYS = ("default_delay_before_ms", "default_delay_after_ms")
_VALID_ON_FAIL = ("abort", "continue")


def _seed_new_script_defaults(payload: dict[str, Any], *, force: bool = False) -> None:
    """新建脚本时把 App 级默认值（设置 → 执行 → 运行节奏）写成脚本初值。

    目前播种：默认执行前/后停顿 + 默认失败策略（重试用尽后的动作）。
    只影响「新建」：已显式带了这些字段的 data（导入/模板）保持原样；运行时不做兜底，
    所以录制转换、复制出来的脚本不会被全局值改变节奏/失败策略。
    """
    settings = payload.get("settings")
    if not isinstance(settings, dict):
        settings = {}
        payload["settings"] = settings
    for key in _DEFAULT_DELAY_KEYS:
        # force：新建空脚本时模板里的 0 也要让位给全局初值（模板值不是用户显式设置）。
        if key in settings and not force:
            continue
        try:
            value = int(config.get(f"engine.{key}", 0) or 0)
        except (TypeError, ValueError):
            value = 0
        settings[key] = max(0, min(600_000, value))
    if "on_fail" not in settings or force:
        value = str(config.get("engine.default_on_fail", "abort") or "abort").strip().lower()
        settings["on_fail"] = value if value in _VALID_ON_FAIL else "abort"


def _save_record(
    *,
    data: dict[str, Any],
    name: str,
    notes: str = "",
    source: str = "manual",
    origin_recording_id: str | None = None,
    script_id: str | None = None,
    created_at: str | None = None,
) -> dict[str, Any]:
    stamp = now_iso()
    record = {
        "id": script_id or _new_id(),
        "name": name,
        "notes": notes,
        "source": source,
        "origin_recording_id": origin_recording_id,
        "schema_version": int(data.get("schema_version") or 1),
        "created_at": created_at or stamp,
        "updated_at": stamp,
        "data": data,
    }
    _write_record(record)
    return record


def create_script(
    session: Session,
    name: str,
    notes: str = "",
    data: dict[str, Any] | None = None,
    source: str = "manual",
) -> dict[str, Any]:
    payload = _normalize_payload(data, name=name, notes=notes)
    _seed_new_script_defaults(payload, force=data is None)
    _ensure_valid(session, payload)
    record = _save_record(
        data=payload,
        name=str(payload["name"]),
        notes=str(payload.get("notes") or ""),
        source=source,
    )
    return _record_to_dict(record)


def create_script_record(
    session: Session | None,
    data: dict[str, Any],
    *,
    name: str,
    notes: str = "",
    source: str = "manual",
    origin_recording_id: str | None = None,
    script_id: str | None = None,
    created_at: str | None = None,
) -> dict[str, Any]:
    """录制转换用：带指定 id / 来源 / 来源录制的脚本落盘。"""
    payload = _normalize_payload(data, name=name, notes=notes)
    record = _save_record(
        data=payload,
        name=str(payload["name"]),
        notes=str(payload.get("notes") or ""),
        source=source,
        origin_recording_id=origin_recording_id,
        script_id=script_id,
        created_at=created_at,
    )
    return _record_to_dict(record)


def update_script(
    session: Session,
    script_id: str,
    name: str | None = None,
    notes: str | None = None,
    data: dict[str, Any] | None = None,
) -> dict[str, Any]:
    record = read_record(script_id)
    if data is not None and not isinstance(data, dict):
        raise ApiError("INVALID_ARGUMENT", "script data must be an object", {"type": type(data).__name__})
    payload = copy.deepcopy(data) if isinstance(data, dict) else copy.deepcopy(record.get("data") or {})
    target_name = (name or "").strip() or str(payload.get("name") or "").strip() or str(record.get("name") or "")
    payload["name"] = target_name
    if notes is None:
        payload.setdefault("notes", record.get("notes") or "")
    else:
        payload["notes"] = str(notes)
    payload.setdefault("schema_version", int(record.get("schema_version") or 1))
    _fold_legacy_retry_defaults(payload)
    normalize_target_resource_ids(payload)
    _ensure_valid(session, payload)
    record["name"] = target_name
    record["notes"] = str(payload.get("notes") or "")
    record["schema_version"] = int(payload.get("schema_version") or 1)
    record["data"] = payload
    record["updated_at"] = now_iso()
    _write_record(record)
    return _record_to_dict(record, _last_runs(session, [str(record["id"])]).get(str(record["id"])))


def sub_script_references(
    script_id: str,
    *,
    ignore_script_ids: set[str] | None = None,
    include_trash: bool = False,
) -> list[dict[str, Any]]:
    """找出哪些脚本节点引用了指定子脚本；ignore 用于批量删除时忽略同批脚本。

    include_trash=True 时把回收站里的脚本也算进来：永久删除一个仍被回收站脚本
    引用的子脚本，会让「恢复父脚本」产生悬空引用，所以 purge 要连回收站一起查。
    """
    target = str(script_id)
    ignore = {str(item) for item in (ignore_script_ids or set())}
    refs: list[dict[str, Any]] = []
    records = list(_records())
    if include_trash:
        directory = _trash_dir()
        if directory.is_dir():
            for path in sorted(directory.glob(f"*{_SUFFIX}")):
                record = _read_record(path)
                if record is not None:
                    records.append(record)
    for record in records:
        owner_id = str(record.get("id") or "")
        if not owner_id or owner_id == target or owner_id in ignore:
            continue
        data = record.get("data")
        steps = data.get("steps") if isinstance(data, dict) else None
        if not isinstance(steps, list):
            continue
        for step in steps:
            if not isinstance(step, dict) or step.get("type") != "sub_script":
                continue
            params = step.get("params")
            if isinstance(params, dict) and str(params.get("script_id") or "") == target:
                refs.append(
                    {
                        "script_id": owner_id,
                        "script_name": str(record.get("name") or owner_id),
                        "step_id": str(step.get("id") or ""),
                        "step_name": str(step.get("name") or step.get("id") or ""),
                    }
                )
    return refs


def missing_sub_script_references(script_id: str) -> list[dict[str, Any]]:
    """递归检查脚本依赖树里所有启用的 sub_script 引用是否存在（用于 run 启动前预检）。"""
    records = {str(record["id"]): record for record in _records() if record.get("id")}
    missing: list[dict[str, Any]] = []
    visited: set[str] = set()
    stack: list[tuple[str, dict[str, Any] | None]] = [(str(script_id), None)]
    while stack:
        current_id, owner = stack.pop()
        if current_id in visited:
            continue
        visited.add(current_id)
        record = records.get(current_id)
        if record is None:
            if owner is not None:
                missing.append(owner)
            continue
        data = record.get("data")
        steps = data.get("steps") if isinstance(data, dict) else None
        if not isinstance(steps, list):
            continue
        for step in steps:
            if not isinstance(step, dict) or step.get("type") != "sub_script":
                continue
            if step.get("enabled") is False:
                continue
            params = step.get("params")
            child_id = str((params or {}).get("script_id") or "") if isinstance(params, dict) else ""
            if not child_id:
                continue
            meta = {
                "script_id": current_id,
                "script_name": str(record.get("name") or current_id),
                "step_id": str(step.get("id") or ""),
                "step_name": str(step.get("name") or step.get("id") or ""),
                "missing_script_id": child_id,
            }
            if child_id not in records:
                missing.append(meta)
                continue
            stack.append((child_id, meta))
    return missing


def _check_deletable_references(
    script_id: str,
    *,
    ignore_references: set[str] | None = None,
    include_trash: bool = False,
) -> None:
    refs = sub_script_references(
        script_id,
        ignore_script_ids=ignore_references,
        include_trash=include_trash,
    )
    if not refs:
        return
    names = "、".join(f"{item['script_name']}（节点 {item['step_id']}）" for item in refs[:5])
    more = f" 等 {len(refs)} 处" if len(refs) > 5 else ""
    raise ApiError(
        "CONFLICT",
        f"脚本被其他脚本引用，不能删除：{names}{more}",
        {"references": refs},
    )


def delete_script(
    session: Session,
    script_id: str,
    *,
    ignore_references: set[str] | None = None,
) -> dict[str, Any]:
    """软删除：脚本文件移入 .trash，30 天内可恢复。

    录制关联（recordings.script_id）先保留，恢复后继续可用；真正 purge 时才清空。
    """
    record = read_record(script_id)
    _check_deletable_references(str(record["id"]), ignore_references=ignore_references)
    deleted_at = now_iso()
    trash_record = {**record, _DELETED_AT_KEY: deleted_at}
    _atomic_write_json(_trash_path(str(record["id"])), trash_record)
    _script_path(str(record["id"])).unlink(missing_ok=True)
    session.flush()
    return {
        "ok": True,
        "id": str(record["id"]),
        "deleted_at": deleted_at,
        "purge_at": _purge_at(deleted_at),
    }


def restore_script(session: Session, script_id: str) -> dict[str, Any]:
    """从回收站恢复：同 id 移回 active 目录；active 已存在则 409。"""
    record = _read_trash_record(script_id)
    if record is None:
        raise not_found("script", script_id)
    if _script_path(script_id).is_file():
        raise ApiError(
            "CONFLICT",
            "脚本已存在，不能从回收站恢复",
            {"id": str(script_id)},
        )
    restored = {key: value for key, value in record.items() if key != _DELETED_AT_KEY}
    restored["updated_at"] = now_iso()
    _write_record(restored)
    _trash_path(script_id).unlink(missing_ok=True)
    session.flush()
    return _record_to_dict(restored, _last_runs(session, [str(restored["id"])]).get(str(restored["id"])))


def purge_script(
    session: Session,
    script_id: str,
    *,
    ignore_references: set[str] | None = None,
) -> dict[str, Any]:
    """永久删除回收站里的脚本；仍被 active 脚本引用 → 409。"""
    record = _read_trash_record(script_id)
    if record is None:
        raise not_found("script", script_id)
    _check_deletable_references(
        str(record["id"]),
        ignore_references=ignore_references,
        include_trash=True,
    )
    _trash_path(script_id).unlink(missing_ok=True)
    # 回收站里的脚本永久删除后，才清空录制的软关联
    session.execute(
        update(Recording)
        .where(Recording.script_id == str(script_id))
        .values(script_id=None)
    )
    session.flush()
    return {"ok": True, "id": str(script_id)}


def empty_trash(session: Session) -> dict[str, Any]:
    """清空回收站：被 active 脚本引用的条目跳过并放进 failed，不中断整批。"""
    purged = 0
    failed: list[dict[str, Any]] = []
    paths = sorted(_trash_dir().glob(f"*{_SUFFIX}")) if _trash_dir().is_dir() else []
    trash_ids = {path.stem for path in paths}
    for path in paths:
        script_id = path.stem
        try:
            # 「清空回收站」= 整批一起永久删除：回收站内部的互相引用不阻塞。
            purge_script(session, script_id, ignore_references=trash_ids)
        except ApiError as exc:
            failed.append({"id": script_id, "code": exc.code, "message": exc.message})
        else:
            purged += 1
    return {"purged": purged, "failed": failed}


def purge_expired_trash(session: Session) -> int:
    """清理超过 30 天的回收站条目；被引用的条目保留并告警，不影响启动。"""
    directory = _trash_dir()
    if not directory.is_dir():
        return 0
    now = datetime.now(UTC)
    purged = 0
    for path in sorted(directory.glob(f"*{_SUFFIX}")):
        record = _read_record(path)
        if record is None:
            continue
        deleted_at = _trash_deleted_at(record, path)
        parsed = _parse_iso(deleted_at)
        if parsed is None or parsed + timedelta(days=TRASH_RETENTION_DAYS) > now:
            continue
        try:
            purge_script(session, path.stem)
        except ApiError as exc:
            logger.warning("skip purging referenced trashed script %s: %s", path.stem, exc.message)
        except Exception:  # noqa: BLE001 - 启动清理失败不能阻塞服务
            logger.exception("failed to purge expired trashed script %s", path.stem)
        else:
            purged += 1
    return purged


def duplicate_script(session: Session, script_id: str, name: str | None = None) -> dict[str, Any]:
    record = read_record(script_id)
    new_name = (name or "").strip() or f"{record.get('name') or '脚本'} 副本"
    payload = copy.deepcopy(record.get("data") or {})
    payload["name"] = new_name
    _fold_legacy_retry_defaults(payload)
    _ensure_valid(session, payload)
    clone = _save_record(
        data=payload,
        name=new_name,
        notes=str(record.get("notes") or ""),
        source=str(record.get("source") or "manual"),
        origin_recording_id=record.get("origin_recording_id"),
    )
    return _record_to_dict(clone)


def import_script(
    session: Session,
    data: dict[str, Any],
    name: str | None = None,
    notes: str | None = None,
    source: str = "imported",
) -> dict[str, Any]:
    """导入：接受脚本 JSON dict（multipart 文件读取与解析在 API 层）。"""
    if not isinstance(data, dict):
        raise ApiError("INVALID_ARGUMENT", "imported script must be a JSON object")
    imported_name = (name or "").strip() or str(data.get("name") or "").strip() or "导入脚本"
    payload = _normalize_payload(data, name=imported_name, notes=notes)
    _ensure_valid(session, payload)
    record = _save_record(
        data=payload,
        name=str(payload["name"]),
        notes=str(payload.get("notes") or ""),
        source=source,
    )
    return _record_to_dict(record)


# ---------------------------------------------------------------- 迁移
def migrate_db_scripts_to_files() -> int:
    """一次性迁移：旧版脚本在 scripts 表里，v0.2.8 起以 JSON 文件为准。

    文件已存在（用户手改过）时不覆盖；全部写成功后再删 DB 行，失败则保留待下次重试。
    """
    with db.session_scope() as session:
        rows = session.execute(select(Script)).scalars().all()
        if not rows:
            return 0
        written = 0
        for row in rows:
            path = _script_path(row.id)
            if path.exists():
                continue
            _write_record(
                {
                    "id": row.id,
                    "name": row.name,
                    "notes": row.notes or "",
                    "source": row.source or "manual",
                    "origin_recording_id": row.origin_recording_id,
                    "schema_version": int(row.schema_version or 1),
                    "created_at": row.created_at,
                    "updated_at": row.updated_at,
                    "data": copy.deepcopy(row.data or {}),
                }
            )
            written += 1
        for row in rows:
            session.delete(row)
        session.flush()
    logger.warning(
        "已把 %d 个脚本从数据库迁移到 %s（scripts 表已清空，脚本以 JSON 文件为准）",
        written,
        config.scripts_dir(),
    )
    return written


__all__ = [
    "MAX_LIMIT",
    "create_script",
    "create_script_record",
    "delete_script",
    "duplicate_script",
    "export_script",
    "get_script",
    "import_script",
    "known_script_ids",
    "list_scripts",
    "migrate_db_scripts_to_files",
    "read_record",
    "read_script_data",
    "script_names",
    "step_count",
    "update_script",
    "validate_data",
]
