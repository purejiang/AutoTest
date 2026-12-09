"""旧脚本 resource-id 迁移：完整包名 ID -> 本地 ID。

只改脚本 JSON 文件（scripts_dir/*.json），不碰数据库/运行快照。
默认 dry-run；调用方显式 apply 才写文件，并在 scripts_dir 下留一份带时间戳的备份。
"""

from __future__ import annotations

import json
import shutil
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

from ..android.resource_id import normalize_target_resource_ids


@dataclass
class MigrationItem:
    path: str
    script_id: str
    changed: bool
    error: str | None = None


def _write_json(path: Path, payload: dict[str, Any]) -> None:
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def migrate_scripts_dir(
    scripts_dir: Path,
    *,
    apply: bool = False,
    backup: bool = True,
) -> list[MigrationItem]:
    root = Path(scripts_dir)
    items: list[MigrationItem] = []
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    backup_root = root / f".resource-id-migration-{stamp}"
    for path in sorted(root.glob("*.json")):
        if path.name.startswith("."):
            continue  # .projects.json 等点开头的不是脚本文件
        script_id = ""
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(payload, dict):
                raise ValueError("script file is not a JSON object")
            script_id = str(payload.get("id") or "")
            data = payload.get("data")
            if not isinstance(data, dict):
                raise ValueError("script file has no data object")
            before = json.dumps(payload, ensure_ascii=False, sort_keys=True)
            normalize_target_resource_ids(data)
            after = json.dumps(payload, ensure_ascii=False, sort_keys=True)
            changed = before != after
            if changed and apply:
                if backup:
                    backup_root.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(path, backup_root / path.name)
                _write_json(path, payload)
            items.append(MigrationItem(str(path), script_id, changed))
        except (OSError, json.JSONDecodeError, ValueError) as exc:
            items.append(MigrationItem(str(path), script_id, False, str(exc)))
    return items


__all__ = ["MigrationItem", "migrate_scripts_dir"]
