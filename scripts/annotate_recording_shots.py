#!/usr/bin/env python3
"""给**已有**录制的事件截图画上点击位置（新录制在采集时就已标注，无需运行本脚本）。

用法：
    python scripts/annotate_recording_shots.py                    # 预览将要标注多少张（不写文件）
    python scripts/annotate_recording_shots.py --apply            # 实际标注（覆盖同名 jpg/png）
    python scripts/annotate_recording_shots.py --recording rec_xxx --apply
    python scripts/annotate_recording_shots.py --force --apply    # 已标注过的也重画

说明：
- 只处理 `payload.screenshot` 指向的 `artifacts/recordings/<id>/shots/NNNN.jpg|png`；
- 已标注过（payload.screenshot_annotated=true 或图片已带标记）的默认跳过，避免重复画圈；
- 点按画红圈+十字，滑动/拖拽画起点红圈+终点蓝圈+连线（与运行截图同一套规则）；
- 标注失败（文件缺失/损坏）只跳过该条，不影响其它记录。
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BACKEND = ROOT / "backend"


def main() -> int:
    parser = argparse.ArgumentParser(description="给已有录制事件截图标注点击位置")
    parser.add_argument("--recording", action="append", default=None, help="只处理指定录制 id（可多次）")
    parser.add_argument("--apply", action="store_true", help="实际写文件；默认只预览")
    parser.add_argument("--force", action="store_true", help="已标注过的也重新标注")
    args = parser.parse_args()

    sys.path.insert(0, str(BACKEND))
    from sqlalchemy import select  # noqa: PLC0415

    from app import config  # noqa: PLC0415
    from app.annotate import annotate_file, marks_from_event_payload  # noqa: PLC0415
    from app.db import session_scope  # noqa: PLC0415
    from app.models import Recording, RecordingEvent  # noqa: PLC0415

    targets = None if not args.recording else set(args.recording)
    artifacts_root = config.artifacts_dir()
    recording_ids: list[str] = []
    with session_scope() as session:
        query = select(Recording.id).order_by(Recording.started_at)
        if targets is not None:
            query = query.where(Recording.id.in_(targets))
        recording_ids = [str(item) for item in session.scalars(query)]

    if not recording_ids:
        print("[annotate] 没有匹配的录制", file=sys.stderr)
        return 1

    planned = skipped = annotated = failed = 0
    for recording_id in recording_ids:
        shots_dir = artifacts_root / "recordings" / recording_id / "shots"
        if not shots_dir.is_dir():
            print(f"[annotate] {recording_id}: 没有截图目录，跳过")
            continue
        with session_scope() as session:
            events = list(
                session.scalars(
                    select(RecordingEvent)
                    .where(RecordingEvent.recording_id == recording_id)
                    .order_by(RecordingEvent.seq)
                )
            )
            for event in events:
                payload = dict(event.payload or {})
                marks = marks_from_event_payload(payload)
                if not marks:
                    continue
                if payload.get("screenshot_annotated") and not args.force:
                    skipped += 1
                    continue
                url = str(payload.get("screenshot") or "")
                name = Path(url).name
                shot = shots_dir / name if name else None
                if shot is None or not shot.is_file():
                    failed += 1
                    continue
                planned += 1
                if not args.apply:
                    continue
                if not annotate_file(shot, marks):
                    failed += 1
                    continue
                if payload.get("screenshot_annotated") is not True:
                    payload["screenshot_annotated"] = True
                    event.payload = payload
                annotated += 1
        print(f"[annotate] {recording_id}: 候选 {planned} 张")

    if args.apply:
        print(f"[annotate] 完成：标注 {annotated} 张，跳过已标注 {skipped} 张，失败 {failed} 张")
    else:
        print(f"[annotate] 预览：将标注 {planned} 张（加 --apply 实际写入），跳过已标注 {skipped} 张，缺失 {failed} 张")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
