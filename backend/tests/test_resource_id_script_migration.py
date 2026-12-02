"""脚本读取/保存时把旧完整 resource-id 规范化为本地 ID。"""

from __future__ import annotations

import json

from app import config, db
from app.services import script_service
from tests.test_runner_kits import make_script, make_step
from tests.test_runner_kits import runner_env as runner_env


def _record(script_id: str, data: dict, target: dict) -> dict:
    data["steps"][0]["params"]["target"] = target
    return {
        "id": script_id,
        "name": "legacy",
        "notes": "",
        "source": "manual",
        "schema_version": 1,
        "created_at": "2026-01-01T00:00:00+00:00",
        "updated_at": "2026-01-01T00:00:00+00:00",
        "data": data,
    }


def _raw_target(script_id: str) -> dict:
    path = config.scripts_dir() / f"{script_id}.json"
    raw = json.loads(path.read_text(encoding="utf-8"))
    return raw["data"]["steps"][0]["params"]["target"]


def test_read_normalizes_legacy_full_resource_id_without_rewriting_file(runner_env):
    script_id = "legacy-resource-read"
    data = make_script([make_step("s1", "click", {"target": {"by": "text", "value": "x"}})])
    script_service._write_record(
        _record(
            script_id,
            data,
            {"by": "resource_id", "value": "com.old.host:id/login_button", "index": 0},
        )
    )

    normalized = script_service.read_script_data(script_id)
    target = normalized["steps"][0]["params"]["target"]
    assert target["value"] == "login_button"
    assert target.get("resource_id_match") in (None, "local")
    # 读取只做内存规范化，不偷偷改用户文件；下一次保存才落盘。
    assert _raw_target(script_id)["value"] == "com.old.host:id/login_button"


def test_update_persists_local_id_and_drops_legacy_exact_field(runner_env):
    script_id = "legacy-resource-write"
    data = make_script([make_step("s1", "click", {"target": {"by": "text", "value": "x"}})])
    script_service._write_record(
        _record(
            script_id,
            data,
            {
                "by": "resource_id",
                "value": "com.old:id/login",
                "resource_id_match": "exact",
                "index": 0,
            },
        )
    )

    with db.session_scope() as session:
        script_service.update_script(session, script_id, data=script_service.read_script_data(script_id))

    target = _raw_target(script_id)
    assert target["value"] == "login"
    assert "resource_id_match" not in target


def test_migrate_tool_dry_run_then_apply_with_backup(tmp_path):
    from app.services.resource_id_migration import migrate_scripts_dir
    from tests.test_runner_kits import make_script, make_step

    scripts_dir = tmp_path / "scripts"
    scripts_dir.mkdir()
    script_id = "legacy-tool"
    data = make_script([make_step("s1", "click", {"target": {"by": "text", "value": "x"}})])
    data["steps"][0]["params"]["target"] = {
        "by": "resource_id",
        "value": "com.old.host:id/login_button",
        "resource_id_match": "exact",
        "index": 0,
    }
    path = scripts_dir / f"{script_id}.json"
    path.write_text(
        json.dumps(
            {
                "id": script_id,
                "name": "legacy",
                "data": data,
                "created_at": "2026-01-01T00:00:00+00:00",
                "updated_at": "2026-01-01T00:00:00+00:00",
                "source": "manual",
                "schema_version": 1,
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    dry = migrate_scripts_dir(scripts_dir)
    assert [item.changed for item in dry] == [True]
    assert json.loads(path.read_text(encoding="utf-8"))["data"]["steps"][0]["params"]["target"][
        "value"
    ] == "com.old.host:id/login_button"

    applied = migrate_scripts_dir(scripts_dir, apply=True)
    assert [item.changed for item in applied] == [True]
    target = json.loads(path.read_text(encoding="utf-8"))["data"]["steps"][0]["params"]["target"]
    assert target["value"] == "login_button"
    assert "resource_id_match" not in target
    backups = list(scripts_dir.glob(".resource-id-migration-*"))
    assert backups and (backups[0] / f"{script_id}.json").is_file()


def test_migrate_tool_reports_invalid_json(tmp_path):
    from app.services.resource_id_migration import migrate_scripts_dir

    scripts_dir = tmp_path / "scripts"
    scripts_dir.mkdir()
    (scripts_dir / "broken.json").write_text("{not-json", encoding="utf-8")
    items = migrate_scripts_dir(scripts_dir)
    assert len(items) == 1
    assert items[0].error
