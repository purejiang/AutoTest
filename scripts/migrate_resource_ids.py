#!/usr/bin/env python3
"""把旧脚本里的完整 resource-id 迁移成本地 ID。

用法：
    python scripts/migrate_resource_ids.py                 # 只预览，不写文件
    python scripts/migrate_resource_ids.py --apply         # 写文件 + 备份
    python scripts/migrate_resource_ids.py --scripts-dir /path/to/scripts --apply
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BACKEND = ROOT / "backend"


def main() -> int:
    parser = argparse.ArgumentParser(description="迁移脚本 resource-id 为本地 ID")
    parser.add_argument("--scripts-dir", type=Path, default=None, help="默认使用当前配置的 scripts_dir")
    parser.add_argument("--apply", action="store_true", help="实际写文件；默认只预览")
    parser.add_argument("--no-backup", action="store_true", help="不生成备份（不推荐）")
    args = parser.parse_args()

    sys.path.insert(0, str(BACKEND))
    from app import config  # noqa: PLC0415
    from app.services.resource_id_migration import migrate_scripts_dir  # noqa: PLC0415

    root = args.scripts_dir or config.scripts_dir()
    if not root.is_dir():
        print(f"[migrate] scripts_dir 不存在：{root}", file=sys.stderr)
        return 1

    items = migrate_scripts_dir(root, apply=args.apply, backup=not args.no_backup)
    changed = [item for item in items if item.changed]
    errors = [item for item in items if item.error]
    for item in changed:
        print(f"{'UPDATE' if args.apply else 'WOULD UPDATE'} {item.path}  id={item.script_id or '-'}")
    for item in errors:
        print(f"SKIP {item.path}: {item.error}", file=sys.stderr)
    print(
        f"[migrate] {'已更新' if args.apply else '预览'} {len(changed)} 个脚本，"
        f"跳过 {len(errors)} 个，共扫描 {len(items)} 个。"
    )
    if changed and not args.apply:
        print("[migrate] 加 --apply 才会写文件。")
    return 1 if errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
