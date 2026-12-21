"""脚本服务（契约 §3 / §7.2）：文件化 CRUD + 校验 + 复制 + 导入导出。

- **脚本的真实存储是 JSON 文件**：`<scripts_dir>/<id>.json`，默认 `~/.autotest/scripts`；
  文件名就是 id，文件内容是 `{id,name,notes,source,origin_recording_id,schema_version,
  created_at,updated_at,data}`（`data` 就是契约里的脚本 JSON）；
- 数据库不再存脚本，只存运行记录（runs/step_results/...）；旧版 scripts 表由
  `migrate_db_scripts_to_files()` 一次性迁移；
- 写文件用「临时文件 + os.replace」原子替换；脚本 JSON 的唯一格式仍由 `app.schemas.ScriptData`
  定义，写入前一律 `schemas.validate_script()`（id 唯一、goto 目标等），失败抛 VALIDATION_ERROR；
- 文件名只允许 `[A-Za-z0-9_-]{1,64}`（防路径穿越）；
- 已解析的记录按 (mtime_ns, size) 进程内缓存（见「记录缓存」），脚本多了之后列表/引用检查/预检
  不必每次全量读盘解析；
- 信封里的归属 / 启停字段（v0.4.0）：``project_id``（所属项目，null = 未归类）、``enabled``
  （false = 禁用：默认不进选择器、禁止运行、被引用时预检报错）、``disabled_reason``。它们不进
  ``data``（导出/导入的是脚本本体），导入的脚本默认「未归类 + 启用」。
"""

from __future__ import annotations

import copy
import functools
import json
import os
import re
import threading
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
from ..run_status import RUN_RESULT_FILTERS, run_result_bucket, valid_run_result_filter

MAX_LIMIT = 500
_SUFFIX = ".json"
_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
# 脚本 id 生成规则（契约 §7.2）：新建 / 复制 / 导入 = 12 位小写十六进制，生成时对
# active 目录与回收站查重；恢复（restore / restore-from-run）与录制转换沿用原 id。
# 旧 32 位十六进制 id 永久有效，文件名正则 _ID_RE 不变。
SCRIPT_ID_HEX_LEN = 12
_SCRIPT_ID_MAX_ATTEMPTS = 8
# 脚本来源（契约 §2.1）与列表排序键；请求参数不在其中 → INVALID_ARGUMENT。
SCRIPT_SOURCES: tuple[str, ...] = ("manual", "mirror", "physical", "imported", "restored")
SCRIPT_SORTS: tuple[str, ...] = (
    "updated_desc",
    "updated_asc",
    "name",
    "last_run_desc",
    "usage_desc",
)
# 「最近常用」排序窗口（天）：只统计窗口内的运行次数。
USAGE_WINDOW_DAYS = 30
# SQLite 对 IN (...) 的绑定变量数有上限（旧版默认 999），按最保守值分批取 last_run。
_LAST_RUN_CHUNK = 400
# 列表的 enabled 过滤值与「未归类」字面量（契约 §7.2）。
_ENABLED_FILTERS: tuple[str, ...] = ("all", "true", "false")
UNASSIGNED = "none"
# 「没传这个字段」的哨兵：update/bulk-update 用它区分「不改」和「显式设为 null / 空」。
_UNSET = object()

# 脚本文件写锁：所有会创建 / 改写 / 移动脚本文件的入口共用同一把可重入锁。
# 锁内完成读改写（例如 update 的版本比较 + 校验 + 落盘），避免并发覆盖人的编辑，
# 也避免“更新与删除/恢复交错”把已删脚本写回。当前后端为单进程，线程锁足够；
# 不支持多个后端进程同时写同一个 scripts_dir。
_SCRIPT_WRITE_LOCK = threading.RLock()


def _serialized_write(fn: Any) -> Any:
    """给脚本写入口加同一把可重入写锁（支持批量入口内部再调用单条写函数）。"""

    @functools.wraps(fn)
    def wrapper(*args: Any, **kwargs: Any) -> Any:
        with _SCRIPT_WRITE_LOCK:
            return fn(*args, **kwargs)

    return wrapper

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


# ---------------------------------------------------------------- 记录缓存
# 脚本是文件：列表、子脚本引用检查、运行预检每次都要读全部脚本。脚本涨到几百上千个、
# 单个几十 KB 之后，「每次请求全量读盘 + json.loads」会变成列表接口最贵的一步。
# 这里按 (mtime_ns, size) 缓存已解析并规范化的记录：没改过的文件只付一次 stat() 的代价；
# 写入/删除/恢复后 mtime 或 size 必然变化，自然失效，不需要显式清理；解析失败的文件
# 不缓存（保持「跳过 + 告警」语义）。
#
# 缓存里的 dict 只在模块内部**只读共享**（_records/_read_record 的调用方不得修改）；
# 对外可修改的副本一律走 read_record()（深拷贝）。
_RECORD_CACHE: dict[str, tuple[int, int, dict[str, Any]]] = {}


def forget_record_cache() -> None:
    """清空记录缓存。测试/工具绕过本模块直接改写脚本文件、且文件时间戳粒度不可靠时调用。"""
    _RECORD_CACHE.clear()


def _file_key(path: Path) -> tuple[int, int] | None:
    try:
        stat = path.stat()
    except OSError:
        return None
    return stat.st_mtime_ns, stat.st_size


def _read_record(path: Path) -> dict[str, Any] | None:
    """读取并解析一个脚本文件；返回的 dict 由缓存共享，调用方不得修改（要改请用 read_record）。"""
    key = _file_key(path)
    if key is None:
        _RECORD_CACHE.pop(str(path), None)
        return None
    cached = _RECORD_CACHE.get(str(path))
    if cached is not None and cached[0] == key[0] and cached[1] == key[1]:
        return cached[2]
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
    _RECORD_CACHE[str(path)] = (key[0], key[1], raw)
    return raw


def _atomic_write_json(path: Path, record: dict[str, Any]) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(record, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)
    # 写入后立即失效缓存：不依赖文件系统 mtime 粒度，避免同 (mtime_ns, size) 读到旧记录。
    _RECORD_CACHE.pop(str(path), None)
    return path


def _write_record(record: dict[str, Any]) -> Path:
    return _atomic_write_json(_script_path(str(record["id"])), record)


def _records() -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    for path in sorted(config.scripts_dir().glob(f"*{_SUFFIX}")):
        # pathlib 的 glob 会匹配点开头的文件；.projects.json 是项目注册表，不是脚本。
        if path.name.startswith("."):
            continue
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
    enabled = record_enabled(record)
    return {
        "id": str(record["id"]),
        "name": str(record.get("name") or ""),
        "notes": str(record.get("notes") or ""),
        "source": str(record.get("source") or "manual"),
        "origin_recording_id": record.get("origin_recording_id"),
        "schema_version": int(record.get("schema_version") or 1),
        "data": data,
        "step_count": step_count(data),
        # 列表摘要：让列表/选择器 UI 不必读完整 data 就能显示「N 变量 · 子脚本 M」。
        "variable_count": variable_count(data),
        "sub_script_count": sub_script_count(data),
        # 归属 / 启停（信封字段）：未归类 = null；禁用时才带原因。
        "project_id": record_project_id(record),
        "enabled": enabled,
        "disabled_reason": str(record.get("disabled_reason") or "") if not enabled else "",
        "created_at": record.get("created_at"),
        "updated_at": record.get("updated_at"),
        "last_run": last_run,
    }


def record_enabled(record: dict[str, Any]) -> bool:
    """只有显式 ``enabled: false`` 才是禁用；缺失 / 其他值一律按启用。"""
    return record.get("enabled") is not False


def record_project_id(record: dict[str, Any]) -> str | None:
    value = record.get("project_id")
    if value is None or str(value).strip() == "":
        return None
    return str(value).strip()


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


def _next_updated_at(previous: Any) -> str:
    """生成严格大于旧 updated_at 的新时间戳（毫秒精度下同毫秒连续写入也保证版本变化）。"""
    stamp = now_iso()
    prev = _parse_iso(previous)
    current = _parse_iso(stamp)
    if prev is not None and current is not None and current <= prev:
        stamp = (prev + timedelta(milliseconds=1)).isoformat(timespec="milliseconds")
    return stamp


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
    """脚本记录的**可修改副本**（深拷贝）；不存在 -> NOT_FOUND。只读场景走 _records()/_read_record()。"""
    path = _script_path(script_id)
    record = _read_record(path) if path.exists() else None
    if record is None:
        raise not_found("script", script_id)
    return copy.deepcopy(record)


def _read_record_fresh(script_id: str) -> dict[str, Any]:
    """写锁内读取最新记录：强制绕过缓存重新解析，避免读到并发/同时间戳的旧版本。"""
    path = _script_path(script_id)
    if not path.exists():
        raise not_found("script", script_id)
    _RECORD_CACHE.pop(str(path), None)
    record = _read_record(path)
    if record is None:
        raise not_found("script", script_id)
    return copy.deepcopy(record)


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


def variable_count(data: Any) -> int:
    if not isinstance(data, dict):
        return 0
    variables = data.get("variables")
    return len(variables) if isinstance(variables, dict) else 0


def sub_script_count(data: Any) -> int:
    if not isinstance(data, dict):
        return 0
    steps = data.get("steps")
    if not isinstance(steps, list):
        return 0
    return sum(1 for step in steps if isinstance(step, dict) and step.get("type") == "sub_script")


def known_script_ids(session: Session | None = None) -> set[str]:
    return {str(record["id"]) for record in _records()}


def disabled_script_ids() -> set[str]:
    """已禁用的脚本 id（校验时用来给「引用了禁用子脚本」加 warning）。"""
    return {str(record["id"]) for record in _records() if not record_enabled(record)}


def validate_data(session: Session | None, data: Any) -> dict[str, Any]:
    """结构 + 语义校验；返回 {valid, errors[], warnings[]}（可直接 JSON 返回）。"""
    result = schemas.validate_script(
        data,
        known_script_ids=known_script_ids(session),
        disabled_script_ids=disabled_script_ids(),
    )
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
    """一次查询取多个脚本的最新 Run，避免列表 N+1；超过绑定变量上限时分批再合并。"""
    ids = [str(script_id) for script_id in script_ids if script_id]
    if not ids:
        return {}
    found: dict[str, dict[str, Any]] = {}
    for start in range(0, len(ids), _LAST_RUN_CHUNK):
        found.update(_last_runs_chunk(session, ids[start : start + _LAST_RUN_CHUNK]))
    return found


def _last_runs_chunk(session: Session, ids: list[str]) -> dict[str, dict[str, Any]]:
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


def _usage_counts(session: Session, script_ids: list[str], since_iso: str) -> dict[str, int]:
    """近窗口内每个脚本的运行次数（sort=usage_desc 排序用），分批避免 SQLite 绑定变量上限。"""
    ids = [str(script_id) for script_id in script_ids if script_id]
    if not ids:
        return {}
    counts: dict[str, int] = {}
    for start in range(0, len(ids), _LAST_RUN_CHUNK):
        chunk = ids[start : start + _LAST_RUN_CHUNK]
        rows = session.execute(
            select(Run.script_id, func.count())
            .where(Run.script_id.in_(chunk))
            .where(func.coalesce(Run.started_at, Run.created_at) >= since_iso)
            .group_by(Run.script_id)
        ).all()
        for script_id, count in rows:
            if script_id:
                counts[str(script_id)] = int(count or 0)
    return counts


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
    """分配一个新的脚本 id：12 位小写十六进制，active + 回收站都不冲突才算成功。

    冲突重试最多 8 次；8 次仍冲突说明目录状态异常（或 id 空间被耗尽），抛 INTERNAL 而不是覆盖文件。
    """
    for _ in range(_SCRIPT_ID_MAX_ATTEMPTS):
        candidate = uuid.uuid4().hex[:SCRIPT_ID_HEX_LEN]
        if not exists(candidate) and not trash_exists(candidate):
            return candidate
    raise ApiError("INTERNAL", "failed to allocate a unique script id")


# ---------------------------------------------------------------- 查询
def _check_list_args(
    *,
    source: str | None,
    result: str | None,
    sort: str | None,
    project_id: str | None = None,
    enabled: str = "all",
) -> None:
    if source is not None and source not in SCRIPT_SOURCES:
        raise ApiError(
            "INVALID_ARGUMENT",
            f"unknown script source filter: {source}",
            {"source": source, "expected": list(SCRIPT_SOURCES)},
        )
    if not valid_run_result_filter(result):
        raise ApiError(
            "INVALID_ARGUMENT",
            f"unknown script result filter: {result}",
            {"result": result, "expected": list(RUN_RESULT_FILTERS)},
        )
    if sort is not None and sort not in SCRIPT_SORTS:
        raise ApiError(
            "INVALID_ARGUMENT",
            f"unknown script sort: {sort}",
            {"sort": sort, "expected": list(SCRIPT_SORTS)},
        )
    if enabled not in _ENABLED_FILTERS:
        raise ApiError(
            "INVALID_ARGUMENT",
            f"unknown enabled filter: {enabled}",
            {"enabled": enabled, "expected": list(_ENABLED_FILTERS)},
        )
    if project_id is not None and project_id != UNASSIGNED:
        from . import project_service  # noqa: PLC0415 - 延迟导入避免循环依赖

        project_service.require_project(project_id)


def _record_source(record: dict[str, Any]) -> str:
    return str(record.get("source") or "manual")


def _effective_project_id(record: dict[str, Any], known: set[str] | None) -> str | None:
    """所属项目；指向已不存在的项目（手改/删项目未迁移）按「未归类」处理。"""
    project_id = record_project_id(record)
    if project_id is None:
        return None
    return project_id if known is None or project_id in known else None


def _filter_records(
    records: list[dict[str, Any]],
    *,
    query: str | None = None,
    origin_recording_id: str | None = None,
    source: str | None = None,
    project_id: str | None = None,
    enabled: str = "all",
) -> list[dict[str, Any]]:
    """不依赖运行记录的过滤（搜索、来源录制、来源、项目、启停），全部在分页之前生效。

    project_id：项目 id 或 ``none``（未归类，含指向已不存在项目的）；enabled：``true`` / ``false``。
    """
    origin = str(origin_recording_id or "").strip()
    text = (query or "").strip().casefold()
    only_project = str(project_id or "").strip() if project_id is not None else ""
    known: set[str] | None = None
    if only_project == UNASSIGNED:
        from . import project_service  # noqa: PLC0415 - 延迟导入避免循环依赖

        known = project_service.known_project_ids()
    picked: list[dict[str, Any]] = []
    for record in records:
        if origin and str(record.get("origin_recording_id") or "") != origin:
            continue
        if source and _record_source(record) != source:
            continue
        if only_project and _effective_project_id(record, known) != (
            None if only_project == UNASSIGNED else only_project
        ):
            continue
        if enabled != "all" and record_enabled(record) is not (enabled == "true"):
            continue
        if text and (
            text not in str(record.get("name") or "").casefold()
            and text not in str(record.get("notes") or "").casefold()
        ):
            continue
        picked.append(record)
    return picked


def _result_bucket(last_run: dict[str, Any] | None) -> str | None:
    """最近一次运行（或从未运行）归到的结果桶。"""
    return run_result_bucket(last_run.get("status") if last_run else None)


def _matches_result(last_run: dict[str, Any] | None, result: str | None) -> bool:
    if result is None:
        return True
    return _result_bucket(last_run) == result


def _sort_records(
    records: list[dict[str, Any]],
    last_runs: dict[str, dict[str, Any]],
    sort: str,
    usage_counts: dict[str, int] | None = None,
) -> list[dict[str, Any]]:
    """稳定排序；updated_desc 是默认且与历史顺序一致（updated_at → created_at → id）。"""
    if sort == "usage_desc":
        # 最近常用：近 30 天运行次数倒序；次数相同按最近运行时间倒序；从未运行排最后；
        # 再按 updated_at → created_at → id 倒序稳定收尾。
        counts = usage_counts or {}

        def usage_key(record: dict[str, Any]) -> tuple[int, str, tuple[str, str, str]]:
            script_id = str(record.get("id") or "")
            run = last_runs.get(script_id) or {}
            stamp = str(run.get("started_at") or run.get("created_at") or "")
            return (int(counts.get(script_id, 0)), stamp, _record_sort_key(record))

        return sorted(records, key=usage_key, reverse=True)
    if sort == "name":
        return sorted(
            records,
            key=lambda record: (
                str(record.get("name") or "").casefold(),
                str(record.get("id") or ""),
            ),
        )
    if sort == "updated_asc":
        return sorted(records, key=_record_sort_key)
    if sort == "last_run_desc":
        # 最近运行越新越靠前；从未运行的排最后（started_at 缺失时退回 created_at）。
        def key(record: dict[str, Any]) -> tuple[int, str]:
            run = last_runs.get(str(record.get("id"))) or {}
            stamp = str(run.get("started_at") or run.get("created_at") or "")
            return (1 if stamp else 0, stamp)

        return sorted(records, key=key, reverse=True)
    return sorted(records, key=_record_sort_key, reverse=True)


def list_scripts(
    session: Session,
    query: str | None = None,
    limit: int = 50,
    offset: int = 0,
    origin_recording_id: str | None = None,
    *,
    source: str | None = None,
    result: str | None = None,
    sort: str = "updated_desc",
    project_id: str | None = None,
    enabled: str = "all",
) -> dict[str, Any]:
    """GET /api/scripts：服务端过滤 + 排序后再分页，total 为命中总数。

    - query：name/notes 模糊匹配；origin_recording_id：只看某次录制生成的脚本；
    - source：脚本来源；result：最近一次运行的结果桶（run_status 口径）；
    - project_id：项目 id 或 ``none``（未归类）；enabled：``true`` / ``false`` / ``all``（默认）；
    - sort：updated_desc（默认）/ updated_asc / name / last_run_desc / usage_desc。
    items 带 step_count / variable_count / sub_script_count / project_id / enabled 与 last_run（只给当前页）。
    """
    limit = max(1, min(int(limit), MAX_LIMIT))
    offset = max(0, int(offset))
    _check_list_args(source=source, result=result, sort=sort, project_id=project_id, enabled=enabled)
    records = _filter_records(
        _records(),
        query=query,
        origin_recording_id=origin_recording_id,
        source=source,
        project_id=project_id,
        enabled=enabled,
    )
    # 结果筛选 / 按最近运行、最近常用排序都需要「全部命中」的 last_run；其余情况只给当前页取。
    needs_all_runs = result is not None or sort in ("last_run_desc", "usage_desc")
    last_runs = _last_runs(session, [str(r["id"]) for r in records]) if needs_all_runs else {}
    if result is not None:
        records = [
            record
            for record in records
            if _matches_result(last_runs.get(str(record["id"])), result)
        ]
    usage_counts: dict[str, int] | None = None
    if sort == "usage_desc":
        since_iso = (datetime.now(UTC) - timedelta(days=USAGE_WINDOW_DAYS)).isoformat(
            timespec="milliseconds"
        )
        usage_counts = _usage_counts(session, [str(r["id"]) for r in records], since_iso)
    records = _sort_records(records, last_runs, sort, usage_counts)
    total = len(records)
    page = records[offset : offset + limit]
    if not needs_all_runs:
        last_runs = _last_runs(session, [str(record["id"]) for record in page])
    return {
        "items": [
            _record_to_dict(record, last_runs.get(str(record["id"])))
            for record in page
        ],
        "total": total,
    }


def script_facets(
    session: Session,
    query: str | None = None,
    origin_recording_id: str | None = None,
    *,
    source: str | None = None,
    result: str | None = None,
    project_id: str | None = None,
    enabled: str = "all",
) -> dict[str, Any]:
    """GET /api/scripts/facets：各筛选维度的计数（标准 faceted search）。

    每个维度在「其他筛选都生效、唯独不限定本维度」的集合上计数，所以 chip 上的数字
    就是点下去会得到的条数；query / origin_recording_id 不是维度，对所有计数都生效。
    返回 {total, results:{success,partial,failed,draft}, sources:{manual,…},
    projects:[{project_id,name,count}]（含未归类 project_id=null，按名称排序、未归类最后）,
    enabled:{on,off}}。
    """
    from . import project_service  # noqa: PLC0415 - 延迟导入避免循环依赖

    _check_list_args(source=source, result=result, sort=None, project_id=project_id, enabled=enabled)
    base = _filter_records(_records(), query=query, origin_recording_id=origin_recording_id)
    last_runs = _last_runs(session, [str(record["id"]) for record in base]) if base else {}
    known = project_service.known_project_ids()

    def pick(
        *,
        only_source: str | None,
        only_result: str | None,
        only_project: str | None,
        only_enabled: str,
    ) -> list[dict[str, Any]]:
        return [
            record
            for record in base
            if (only_source is None or _record_source(record) == only_source)
            and _matches_result(last_runs.get(str(record["id"])), only_result)
            and _matches_project(record, only_project, known)
            and (only_enabled == "all" or record_enabled(record) is (only_enabled == "true"))
        ]

    others = {
        "only_source": source,
        "only_result": result,
        "only_project": project_id,
        "only_enabled": enabled,
    }
    results = {bucket: 0 for bucket in RUN_RESULT_FILTERS}
    for record in pick(**{**others, "only_result": None}):
        bucket = _result_bucket(last_runs.get(str(record["id"])))
        if bucket:
            results[bucket] += 1
    sources = {name: 0 for name in SCRIPT_SOURCES}
    for record in pick(**{**others, "only_source": None}):
        name = _record_source(record)
        sources[name] = sources.get(name, 0) + 1
    # 项目维度：注册表里的项目都列（0 个也列，下拉里仍可点），未归类最后。
    registry = project_service.load_projects()
    project_counts: dict[str, int] = {str(item["id"]): 0 for item in registry}
    unassigned = 0
    for record in pick(**{**others, "only_project": None}):
        effective = _effective_project_id(record, known)
        if effective is None:
            unassigned += 1
        else:
            project_counts[effective] = project_counts.get(effective, 0) + 1
    projects = [
        {
            "project_id": str(item["id"]),
            "name": str(item.get("name") or ""),
            "count": project_counts.get(str(item["id"]), 0),
        }
        for item in registry
    ]
    projects.append({"project_id": None, "name": "未归类", "count": unassigned})
    enabled_counts = {"on": 0, "off": 0}
    for record in pick(**{**others, "only_enabled": "all"}):
        enabled_counts["on" if record_enabled(record) else "off"] += 1
    return {
        "total": len(pick(**others)),
        "results": results,
        "sources": sources,
        "projects": projects,
        "enabled": enabled_counts,
    }


def _matches_project(record: dict[str, Any], only_project: str | None, known: set[str]) -> bool:
    if only_project is None:
        return True
    wanted = None if only_project == UNASSIGNED else only_project
    return _effective_project_id(record, known) == wanted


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


def _normalize_project_id(value: Any) -> str | None:
    """project_id 入参归一：None / 空串 / ``none`` = 未归类；否则必须是已存在的项目（422）。"""
    if value is None or str(value).strip() == "" or str(value).strip() == UNASSIGNED:
        return None
    project_id = str(value).strip()
    from . import project_service  # noqa: PLC0415 - 延迟导入避免循环依赖

    if project_service.get_project(project_id) is None:
        raise ApiError(
            "VALIDATION_ERROR",
            f"项目不存在：{project_id}",
            {"field": "project_id", "id": project_id},
        )
    return project_id


def _normalize_disabled_reason(value: Any) -> str:
    return str(value or "").strip()[:500]


def _apply_metadata(
    record: dict[str, Any],
    *,
    project_id: Any = _UNSET,
    enabled: Any = _UNSET,
    disabled_reason: Any = _UNSET,
) -> None:
    """把显式传入的归属 / 启停字段写到记录上；没传（_UNSET）的保持不变。

    启用（enabled=true）时顺带清空 disabled_reason；单独改 reason 只在禁用状态下保留。
    """
    if project_id is not _UNSET:
        record["project_id"] = _normalize_project_id(project_id)
    if enabled is not _UNSET:
        record["enabled"] = bool(enabled)
    if disabled_reason is not _UNSET:
        record["disabled_reason"] = _normalize_disabled_reason(disabled_reason)
    if record_enabled(record):
        record["disabled_reason"] = ""
    else:
        record.setdefault("disabled_reason", "")


def _save_record(
    *,
    data: dict[str, Any],
    name: str,
    notes: str = "",
    source: str = "manual",
    origin_recording_id: str | None = None,
    script_id: str | None = None,
    created_at: str | None = None,
    project_id: str | None = None,
    enabled: bool = True,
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
        # 归属 / 启停：新建的脚本默认未归类 + 启用（显式写出，文件自解释）。
        "project_id": _normalize_project_id(project_id),
        "enabled": bool(enabled),
        "disabled_reason": "",
        "data": data,
    }
    _write_record(record)
    return record


@_serialized_write
def create_script(
    session: Session,
    name: str,
    notes: str = "",
    data: dict[str, Any] | None = None,
    source: str = "manual",
    project_id: str | None = None,
) -> dict[str, Any]:
    payload = _normalize_payload(data, name=name, notes=notes)
    _seed_new_script_defaults(payload, force=data is None)
    _ensure_valid(session, payload)
    record = _save_record(
        data=payload,
        name=str(payload["name"]),
        notes=str(payload.get("notes") or ""),
        source=source,
        project_id=project_id,
    )
    return _record_to_dict(record)


@_serialized_write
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
    project_id: str | None = None,
) -> dict[str, Any]:
    """录制转换 / 快照恢复用：带指定 id / 来源 / 来源录制 / 项目的脚本落盘。"""
    payload = _normalize_payload(data, name=name, notes=notes)
    record = _save_record(
        data=payload,
        name=str(payload["name"]),
        notes=str(payload.get("notes") or ""),
        source=source,
        origin_recording_id=origin_recording_id,
        script_id=script_id,
        created_at=created_at,
        project_id=project_id,
    )
    return _record_to_dict(record)


@_serialized_write
def restore_script_from_run(session: Session, run_id: int) -> dict[str, Any]:
    """从运行快照恢复丢失的脚本文件（保留原 script_id）；exists 检查与创建在同一写锁内。"""
    run = session.get(Run, int(run_id))
    if run is None:
        raise ApiError("NOT_FOUND", f"run {run_id} not found", {"id": run_id})
    script_id = str(run.script_id or "").strip()
    if not script_id:
        raise ApiError("INVALID_ARGUMENT", "run has no script_id", {"id": run_id})
    if exists(script_id) or trash_exists(script_id):
        raise ApiError(
            "CONFLICT",
            "script already exists (active or in trash)",
            {"id": script_id},
        )
    snapshot = run.script_snapshot if isinstance(run.script_snapshot, dict) else None
    if not snapshot or not snapshot.get("steps"):
        raise ApiError("INVALID_ARGUMENT", "run has no usable script snapshot", {"id": run_id})
    record = create_script_record(
        session,
        snapshot,
        name=str(run.script_name or snapshot.get("name") or script_id),
        source="restored",
        script_id=script_id,
        created_at=run.created_at,
    )
    logger.info("script restored from run snapshot: %s <- run %s", script_id, run_id)
    return record


@_serialized_write
def update_script(
    session: Session,
    script_id: str,
    name: str | None = None,
    notes: str | None = None,
    data: dict[str, Any] | None = None,
    *,
    project_id: Any = _UNSET,
    enabled: Any = _UNSET,
    disabled_reason: Any = _UNSET,
    expected_updated_at: str | None = None,
) -> dict[str, Any]:
    """更新脚本。name/notes/data 任一传入 = 内容修改（校验 + 刷新 updated_at）；
    只传归属 / 启停字段 = 元数据修改：不重新校验内容、不改 updated_at（「最近修改」仍指内容改动）。
    project_id / enabled / disabled_reason 未传（_UNSET）时保持原值；显式传 null / 空串 = 未归类。

    expected_updated_at：可选乐观并发版本（读取时的 updated_at）。传入时在同一把脚本写锁内
    与当前记录比较，不一致抛 409 CONFLICT（details.current_updated_at）；不传保持旧行为。
    """
    record = _read_record_fresh(script_id)
    if expected_updated_at is not None:
        current_version = str(record.get("updated_at") or "")
        if current_version != str(expected_updated_at):
            raise ApiError(
                "CONFLICT",
                "script has been modified",
                {
                    "reason": "updated_at_mismatch",
                    "script_id": str(record["id"]),
                    "expected_updated_at": str(expected_updated_at),
                    "current_updated_at": current_version,
                },
            )
    content_changed = data is not None or name is not None or notes is not None
    metadata_given = any(value is not _UNSET for value in (project_id, enabled, disabled_reason))
    if not content_changed and not metadata_given:
        raise ApiError("INVALID_ARGUMENT", "nothing to update", {"id": str(record["id"])})
    if content_changed:
        if data is not None and not isinstance(data, dict):
            raise ApiError("INVALID_ARGUMENT", "script data must be an object", {"type": type(data).__name__})
        payload = (
            copy.deepcopy(data) if isinstance(data, dict) else copy.deepcopy(record.get("data") or {})
        )
        target_name = (
            (name or "").strip() or str(payload.get("name") or "").strip() or str(record.get("name") or "")
        )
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
        record["updated_at"] = _next_updated_at(record.get("updated_at"))
    # 先归一（项目不存在 → 422，此时记录还没被改动），再写。
    normalized = {
        "project_id": _normalize_project_id(project_id) if project_id is not _UNSET else _UNSET,
        "enabled": bool(enabled) if enabled is not _UNSET else _UNSET,
        "disabled_reason": (
            _normalize_disabled_reason(disabled_reason) if disabled_reason is not _UNSET else _UNSET
        ),
    }
    _apply_metadata(record, **normalized)
    _write_record(record)
    return _record_to_dict(record, _last_runs(session, [str(record["id"])]).get(str(record["id"])))


def script_ids_in_project(project_id: str | None) -> list[str]:
    """属于某项目的脚本 id（project_id 为 None = 未归类，含指向已不存在项目的）。"""
    from . import project_service  # noqa: PLC0415 - 延迟导入避免循环依赖

    known = project_service.known_project_ids()
    wanted = str(project_id or "").strip() or None
    return [
        str(record["id"])
        for record in _records()
        if _effective_project_id(record, known) == wanted
    ]


@_serialized_write
def bulk_update_scripts(
    session: Session,
    script_ids: list[str],
    *,
    project_id: Any = _UNSET,
    enabled: Any = _UNSET,
    disabled_reason: Any = _UNSET,
) -> dict[str, Any]:
    """批量改归属 / 启停：单条失败不影响其他，返回 {updated, failed:[{id,code,message}]}（同 bulk-delete）。"""
    if all(value is _UNSET for value in (project_id, enabled, disabled_reason)):
        raise ApiError("INVALID_ARGUMENT", "nothing to update", {"fields": []})
    # 先整体校验一次（项目不存在时整批拒绝，而不是每条都失败一遍）。
    if project_id is not _UNSET:
        _normalize_project_id(project_id)
    updated = 0
    failed: list[dict[str, Any]] = []
    for script_id in dict.fromkeys(str(item) for item in script_ids):
        try:
            update_script(
                session,
                script_id,
                project_id=project_id,
                enabled=enabled,
                disabled_reason=disabled_reason,
            )
        except ApiError as exc:
            failed.append({"id": script_id, "code": exc.code, "message": exc.message})
        except Exception as exc:  # noqa: BLE001 - 单条失败不能中断整批
            logger.exception("bulk update script failed: %s", script_id)
            failed.append({"id": script_id, "code": "INTERNAL", "message": f"{type(exc).__name__}: {exc}"})
        else:
            updated += 1
    return {"updated": updated, "failed": failed}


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


def disabled_sub_script_references(script_id: str) -> list[dict[str, Any]]:
    """递归找出依赖树里「启用的 sub_script 节点引用了已禁用脚本」的位置（run 启动前预检）。

    与 missing_sub_script_references 同口径：只沿启用的节点递归，不进入禁用子脚本的内部
    （它本来就不该跑）；缺失的引用由 missing 检查负责，这里不重复报。
    """
    records = {str(record["id"]): record for record in _records() if record.get("id")}
    disabled: list[dict[str, Any]] = []
    visited: set[str] = set()
    stack: list[str] = [str(script_id)]
    while stack:
        current_id = stack.pop()
        if current_id in visited:
            continue
        visited.add(current_id)
        record = records.get(current_id)
        data = record.get("data") if record else None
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
            child = records.get(child_id)
            if child is None or record_enabled(child):
                stack.append(child_id)
                continue
            disabled.append(
                {
                    "script_id": current_id,
                    "script_name": str((records.get(current_id) or {}).get("name") or current_id),
                    "step_id": str(step.get("id") or ""),
                    "step_name": str(step.get("name") or step.get("id") or ""),
                    "disabled_script_id": child_id,
                    "disabled_script_name": str(child.get("name") or child_id),
                    "disabled_reason": str(child.get("disabled_reason") or ""),
                }
            )
    return disabled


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


@_serialized_write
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


@_serialized_write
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


@_serialized_write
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


@_serialized_write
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


@_serialized_write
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


@_serialized_write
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
        # 副本留在同一个项目里，且一律是启用的（新副本是新的工作脚本）。
        project_id=record_project_id(record),
    )
    return _record_to_dict(clone)


@_serialized_write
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
@_serialized_write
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
    "SCRIPT_SOURCES",
    "SCRIPT_SORTS",
    "UNASSIGNED",
    "bulk_update_scripts",
    "create_script",
    "create_script_record",
    "delete_script",
    "disabled_script_ids",
    "disabled_sub_script_references",
    "duplicate_script",
    "export_script",
    "forget_record_cache",
    "get_script",
    "import_script",
    "known_script_ids",
    "list_scripts",
    "migrate_db_scripts_to_files",
    "read_record",
    "read_script_data",
    "record_enabled",
    "record_project_id",
    "restore_script",
    "restore_script_from_run",
    "script_facets",
    "script_ids_in_project",
    "script_names",
    "step_count",
    "sub_script_count",
    "update_script",
    "validate_data",
    "variable_count",
]
