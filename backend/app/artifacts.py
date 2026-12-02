"""产物行工厂与文件名清洗（单一来源）。

logcat / network / 截图 / 失败现场都需要写 `Artifact` 行；产物名和文件名又需要
一致的清洗规则（保留中文、去掉路径分隔符）。这里集中两件事：
- `artifact_row()`：只构造未落库的 ORM 对象，事务边界仍由调用方决定；
- `safe_artifact_name()` / `safe_serial()`：产物名、zip 文件名、设备 serial 的清洗。
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from .models import Artifact, now_iso

# 允许中文、字母、数字、下划线、点、短横线；路径分隔符/空格/控制字符统一变 `_`。
_NAME_RE = re.compile(r"[^A-Za-z0-9\u4e00-\u9fff_.\-]+")
# serial 只用于文件名，保留 ASCII 更稳；`adb-xxx._adb-tls-connect._tcp` 这类要保留点/短横线。
_SERIAL_RE = re.compile(r"[^A-Za-z0-9._\-]+")


def safe_serial(serial: str | None, fallback: str = "device") -> str:
    """设备 serial -> 文件名安全片段（保留点/短横线，避免路径注入）。"""
    cleaned = _SERIAL_RE.sub("_", str(serial or "").strip()).strip("._")
    return cleaned or fallback


def safe_artifact_name(name: str | None, fallback: str = "artifact", max_len: int = 80) -> str:
    """产物名/zip 文件名安全片段：保留中文，去掉路径分隔符，限长。"""
    cleaned = _NAME_RE.sub("_", str(name or "").strip())
    cleaned = cleaned.strip("._")[:max_len].strip("._")
    return cleaned or fallback


def artifact_row(
    *,
    run_id: int | None,
    kind: str,
    name: str,
    path: str | Path,
    step_result_id: int | None = None,
    meta: dict[str, Any] | None = None,
    size: int | None = None,
) -> Artifact:
    """构造一个 Artifact 行；不落库，由调用方 session.add / add_all。"""
    path_obj = Path(path)
    if size is None:
        try:
            size = path_obj.stat().st_size
        except OSError:
            size = 0
    return Artifact(
        run_id=run_id,
        step_result_id=step_result_id,
        kind=str(kind),
        name=str(name),
        path=str(path_obj),
        size=int(size or 0),
        meta=dict(meta or {}),
        created_at=now_iso(),
    )
