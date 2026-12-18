"""脚本 CRUD / 校验 / 导入导出 / 快捷运行（契约 §3、§7.2）。"""

from __future__ import annotations

import json
import re

import tests.test_core_support as support
from app import db, models

core_client = support.core_client

# 新建 / 复制 / 导入的脚本 id 规则（契约 §7.2）：12 位小写十六进制。
_NEW_ID_RE = re.compile(r"^[0-9a-f]{12}$")

THREE_STEPS = {
    "schema_version": 1,
    "name": "三步脚本",
    "notes": "note",
    "variables": {"account": "demo"},
    "settings": {"default_timeout_ms": 8000, "on_fail": "abort", "logcat": False, "retry": None, "screenshot_on_fail": True},
    "defaults": {"retry": None},
    "steps": [
        {
            "id": f"s{index}",
            "name": f"步骤{index}",
            "type": "click",
            "params": {"target": {"by": "text", "value": f"按钮{index}"}},
        }
        for index in range(1, 4)
    ],
}


def _create(client, name: str = "登录流程") -> dict:
    response = client.post("/api/scripts", json={"name": name})
    assert response.status_code == 200, response.text
    return response.json()


def test_create_defaults_to_empty_script(core_client) -> None:
    script = _create(core_client)
    assert _NEW_ID_RE.fullmatch(script["id"])
    assert script["name"] == "登录流程"
    assert script["source"] == "manual"
    assert script["origin_recording_id"] is None
    assert script["schema_version"] == 1
    assert script["step_count"] == 1
    assert script["data"]["name"] == "登录流程"
    assert script["last_run"] is None
    assert script["created_at"] and script["updated_at"]

    fetched = core_client.get(f"/api/scripts/{script['id']}")
    assert fetched.status_code == 200
    assert fetched.json()["id"] == script["id"]


def _insert_run(
    run_id: int,
    script_id: str,
    status: str = "succeeded",
    *,
    duration_ms: int = 1000,
) -> None:
    stamp = models.now_iso()
    with db.session_scope() as session:
        session.add(
            models.Run(
                id=run_id,
                script_id=script_id,
                script_name="run",
                device_serial="fake-1",
                status=status,
                started_at=stamp,
                ended_at=stamp,
                step_index=3,
                total_steps=3,
                summary={"duration_ms": duration_ms, "passed_steps": 3},
            )
        )


def test_list_scripts_includes_latest_run(core_client) -> None:
    first = _create(core_client, "有运行")
    second = _create(core_client, "无运行")
    _insert_run(101, first["id"], "failed", duration_ms=500)
    _insert_run(102, first["id"], "succeeded", duration_ms=1200)

    body = core_client.get("/api/scripts").json()
    items = {item["id"]: item for item in body["items"]}
    latest = items[first["id"]]["last_run"]
    assert latest["id"] == 102
    assert latest["status"] == "succeeded"
    assert latest["summary"]["duration_ms"] == 1200
    assert latest["device_serial"] == "fake-1"
    assert items[second["id"]]["last_run"] is None

    detail = core_client.get(f"/api/scripts/{first['id']}").json()
    assert detail["last_run"]["id"] == 102

    updated = core_client.put(f"/api/scripts/{first['id']}", json={"name": "改名后"})
    assert updated.status_code == 200, updated.text
    assert updated.json()["last_run"]["id"] == 102

    deleted = core_client.delete("/api/runs/102")
    assert deleted.status_code == 200, deleted.text
    fallback = core_client.get(f"/api/scripts/{first['id']}").json()
    assert fallback["last_run"]["id"] == 101
    assert fallback["last_run"]["status"] == "failed"


def test_list_query_and_pagination(core_client) -> None:
    for name in ("登录流程", "登出流程", "数据清理"):
        _create(core_client, name)
    listed = core_client.get("/api/scripts")
    assert listed.status_code == 200
    body = listed.json()
    assert body["total"] == 3
    assert len(body["items"]) == 3
    assert all("step_count" in item for item in body["items"])

    filtered = core_client.get("/api/scripts", params={"query": "登"})
    assert filtered.status_code == 200
    assert filtered.json()["total"] == 2
    assert {item["name"] for item in filtered.json()["items"]} == {"登录流程", "登出流程"}

    paged = core_client.get("/api/scripts", params={"limit": 2, "offset": 0})
    assert len(paged.json()["items"]) == 2
    page2 = core_client.get("/api/scripts", params={"limit": 2, "offset": 2})
    assert len(page2.json()["items"]) == 1
    assert paged.json()["total"] == 3


def test_update_replaces_data_and_step_count(core_client) -> None:
    script = _create(core_client)
    response = core_client.put(f"/api/scripts/{script['id']}", json={"name": "改名脚本", "data": THREE_STEPS})
    assert response.status_code == 200, response.text
    updated = response.json()
    assert updated["name"] == "改名脚本"
    assert updated["data"]["name"] == "改名脚本"
    assert updated["step_count"] == 3
    assert updated["data"]["variables"] == {"account": "demo"}


def test_update_validation_error_envelope(core_client) -> None:
    script = _create(core_client)
    duplicated = json.loads(json.dumps(THREE_STEPS))
    duplicated["steps"][1]["id"] = duplicated["steps"][0]["id"]
    response = core_client.put(f"/api/scripts/{script['id']}", json={"data": duplicated})
    assert response.status_code == 422
    body = response.json()["error"]
    assert body["code"] == "VALIDATION_ERROR"
    codes = {item["code"] for item in body["details"]["errors"]}
    assert "duplicate_step_id" in codes


def test_update_expected_updated_at_match_and_conflict(core_client) -> None:
    """expected_updated_at 匹配才写入；过期版本返回冲突和当前版本，且不覆盖内容。"""
    script = _create(core_client)
    first = core_client.put(
        f"/api/scripts/{script['id']}",
        json={"name": "第一次修改", "expected_updated_at": script["updated_at"]},
    )
    assert first.status_code == 200, first.text
    updated = first.json()
    assert updated["name"] == "第一次修改"
    assert updated["updated_at"] > script["updated_at"]

    stale = core_client.put(
        f"/api/scripts/{script['id']}",
        json={"name": "过期覆盖", "expected_updated_at": script["updated_at"]},
    )
    assert stale.status_code == 409
    error = stale.json()["error"]
    assert error["code"] == "CONFLICT"
    assert error["details"]["reason"] == "updated_at_mismatch"
    assert error["details"]["expected_updated_at"] == script["updated_at"]
    assert error["details"]["current_updated_at"] == updated["updated_at"]
    assert error["details"]["script_id"] == script["id"]
    current = core_client.get(f"/api/scripts/{script['id']}").json()
    assert current["name"] == "第一次修改"
    assert current["updated_at"] == updated["updated_at"]

    # 不传 expected_updated_at 的旧调用保持原行为。
    legacy = core_client.put(f"/api/scripts/{script['id']}", json={"name": "旧调用"})
    assert legacy.status_code == 200, legacy.text
    legacy_updated = legacy.json()
    assert legacy_updated["name"] == "旧调用"
    assert legacy_updated["updated_at"] > updated["updated_at"]


def test_update_expected_updated_at_metadata_and_validation(core_client) -> None:
    script = _create(core_client)
    # 元数据更新带版本：匹配时不刷新 updated_at；不匹配时冲突。
    meta = core_client.put(
        f"/api/scripts/{script['id']}",
        json={"enabled": False, "disabled_reason": "暂停", "expected_updated_at": script["updated_at"]},
    )
    assert meta.status_code == 200, meta.text
    meta_body = meta.json()
    assert meta_body["enabled"] is False
    assert meta_body["updated_at"] == script["updated_at"]

    conflict = core_client.put(
        f"/api/scripts/{script['id']}",
        json={"enabled": True, "expected_updated_at": "1999-01-01T00:00:00.000+00:00"},
    )
    assert conflict.status_code == 409
    assert core_client.get(f"/api/scripts/{script['id']}").json()["enabled"] is False

    # 校验失败不写文件、不刷新版本（即使版本匹配）。
    invalid = json.loads(json.dumps(THREE_STEPS))
    invalid["steps"][1]["id"] = invalid["steps"][0]["id"]
    rejected = core_client.put(
        f"/api/scripts/{script['id']}",
        json={"data": invalid, "expected_updated_at": script["updated_at"]},
    )
    assert rejected.status_code == 422
    after = core_client.get(f"/api/scripts/{script['id']}").json()
    assert after["updated_at"] == script["updated_at"]
    assert after["step_count"] == 1


def test_update_updated_at_strictly_increases_on_rapid_writes(core_client) -> None:
    """毫秒精度下连续内容更新也必须得到严格递增的新版本号。"""
    script = _create(core_client)
    previous = script["updated_at"]
    for index in range(5):
        response = core_client.put(f"/api/scripts/{script['id']}", json={"notes": f"note-{index}"})
        assert response.status_code == 200, response.text
        current = response.json()["updated_at"]
        assert current > previous
        previous = current


def test_create_invalid_script_rejected(core_client) -> None:
    response = core_client.post("/api/scripts", json={"name": "坏脚本", "data": {"steps": []}})
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"


def test_new_script_seeds_global_default_delays(core_client) -> None:
    """设置 → 执行 的全局默认停顿只作为新建脚本的初值。"""
    put = core_client.put(
        "/api/settings",
        json={
            "values": {
                "engine.default_delay_before_ms": 300,
                "engine.default_delay_after_ms": 200,
            }
        },
    )
    assert put.status_code == 200, put.text
    created = _create(core_client, name="默认停顿脚本")
    settings = created["data"]["settings"]
    assert settings["default_delay_before_ms"] == 300
    assert settings["default_delay_after_ms"] == 200


def test_explicit_delay_settings_are_not_overwritten(core_client) -> None:
    """导入/模板/录制自带停顿值时不被全局初值覆盖（录制显式 0 就保持 0）。"""
    core_client.put("/api/settings", json={"values": {"engine.default_delay_before_ms": 300}})
    data = json.loads(json.dumps(THREE_STEPS))
    data["settings"]["default_delay_before_ms"] = 0
    data["settings"]["default_delay_after_ms"] = 0
    response = core_client.post("/api/scripts", json={"name": "显式零停顿", "data": data})
    assert response.status_code == 200, response.text
    settings = response.json()["data"]["settings"]
    assert settings["default_delay_before_ms"] == 0
    assert settings["default_delay_after_ms"] == 0


def test_new_script_seeds_global_default_on_fail(core_client) -> None:
    """设置 → 执行 的默认失败策略只作为新建脚本的初值。"""
    put = core_client.put("/api/settings", json={"values": {"engine.default_on_fail": "continue"}})
    assert put.status_code == 200, put.text
    created = _create(core_client, name="默认失败策略脚本")
    assert created["data"]["settings"]["on_fail"] == "continue"

    # 显式带了 on_fail 的 data（导入/模板）不被全局值覆盖。
    data = json.loads(json.dumps(THREE_STEPS))
    data["settings"]["on_fail"] = "abort"
    response = core_client.post("/api/scripts", json={"name": "显式失败策略", "data": data})
    assert response.status_code == 200, response.text
    assert response.json()["data"]["settings"]["on_fail"] == "abort"


def test_legacy_defaults_retry_folds_into_settings(core_client) -> None:
    """旧脚本的 defaults.retry 落盘时折叠到 settings.retry，避免双源。"""
    data = json.loads(json.dumps(THREE_STEPS))
    data["settings"]["retry"] = None
    data["defaults"]["retry"] = {"count": 2, "interval_ms": 500}
    response = core_client.post("/api/scripts", json={"name": "旧重试脚本", "data": data})
    assert response.status_code == 200, response.text
    settings = response.json()["data"]["settings"]
    assert settings["retry"] == {"count": 2, "interval_ms": 500}
    assert response.json()["data"]["defaults"]["retry"] is None

    # 已有 settings.retry 时以 settings 为准，defaults.retry 仍被清空。
    data = json.loads(json.dumps(THREE_STEPS))
    data["settings"]["retry"] = {"count": 1, "interval_ms": 1000}
    data["defaults"]["retry"] = {"count": 9, "interval_ms": 9000}
    response = core_client.post("/api/scripts", json={"name": "双源重试", "data": data})
    assert response.status_code == 200, response.text
    assert response.json()["data"]["settings"]["retry"] == {"count": 1, "interval_ms": 1000}
    assert response.json()["data"]["defaults"]["retry"] is None


def test_default_rerun_safety_roundtrip(core_client) -> None:
    """脚本级「新建节点默认重跑安全性」可保存/读回，缺省为 safe。"""
    created = _create(core_client, name="默认安全性")
    assert created["data"]["settings"]["default_rerun_safety"] == "safe"

    data = json.loads(json.dumps(THREE_STEPS))
    data["settings"]["default_rerun_safety"] = "destructive"
    response = core_client.post("/api/scripts", json={"name": "破坏性默认", "data": data})
    assert response.status_code == 200, response.text
    assert response.json()["data"]["settings"]["default_rerun_safety"] == "destructive"

    bad = json.loads(json.dumps(THREE_STEPS))
    bad["settings"]["default_rerun_safety"] = "unsafe"
    response = core_client.post("/api/scripts", json={"name": "非法安全性", "data": bad})
    assert response.status_code == 422


def test_validation_error_message_points_to_node(core_client) -> None:
    """前端 toast 只展示 message：必须带节点 id/名称，否则用户不知道是哪个节点。"""
    script = _create(core_client)
    broken = json.loads(json.dumps(THREE_STEPS))
    broken["steps"][1]["params"]["target"]["value"] = ""
    response = core_client.put(f"/api/scripts/{script['id']}", json={"data": broken})
    assert response.status_code == 422
    error = response.json()["error"]["details"]["errors"][0]
    assert error["path"].startswith("script.steps.1")
    assert "节点 s2（步骤2）" in error["message"]
    assert "target by=text requires value" in error["message"]
    assert "Value error," not in error["message"]


def test_validate_endpoint(core_client) -> None:
    valid = core_client.post("/api/scripts/validate", json={"data": support.empty_script("ok")})
    assert valid.status_code == 200
    assert valid.json()["valid"] is True
    assert valid.json()["errors"] == []

    broken = json.loads(json.dumps(THREE_STEPS))
    broken["steps"][0]["on_fail"] = {"action": "goto", "target_id": "missing"}
    invalid = core_client.post("/api/scripts/validate", json={"data": broken})
    assert invalid.status_code == 200
    body = invalid.json()
    assert body["valid"] is False
    assert {item["code"] for item in body["errors"]} == {"goto_target_missing"}


def test_validate_rejects_invalid_variable_names_and_cycles(core_client) -> None:
    data = json.loads(json.dumps(THREE_STEPS))
    data["variables"] = {"bad name": "x"}
    body = core_client.post("/api/scripts/validate", json={"data": data}).json()
    assert body["valid"] is False
    assert {item["code"] for item in body["errors"]} == {"invalid_variable_name"}

    data = json.loads(json.dumps(THREE_STEPS))
    data["variables"] = {"a": "{{b}}", "b": "{{a}}"}
    body = core_client.post("/api/scripts/validate", json={"data": data}).json()
    assert body["valid"] is False
    assert {item["code"] for item in body["errors"]} == {"variable_cycle"}


def test_validate_required_variables_must_be_declared(core_client) -> None:
    data = json.loads(json.dumps(THREE_STEPS))
    data["required_variables"] = ["missing"]
    body = core_client.post("/api/scripts/validate", json={"data": data}).json()
    assert body["valid"] is False
    assert {item["code"] for item in body["errors"]} == {"required_variable_undeclared"}

    data["required_variables"] = ["account", "account"]
    body = core_client.post("/api/scripts/validate", json={"data": data}).json()
    assert body["valid"] is False
    assert {item["code"] for item in body["errors"]} == {"duplicate_required_variable"}


def test_validate_warns_missing_sub_script(core_client) -> None:
    data = json.loads(json.dumps(THREE_STEPS))
    data["steps"] = [
        {
            "id": "sub1",
            "type": "sub_script",
            "params": {"script_id": "not-exists", "variables": {}},
        }
    ]
    response = core_client.post("/api/scripts/validate", json={"data": data})
    assert response.status_code == 200
    codes = {item["code"] for item in response.json()["warnings"]}
    assert "sub_script_missing" in codes


def test_delete_script_blocked_when_referenced_as_sub_script(core_client) -> None:
    child = _create(core_client, name="被引用子脚本")
    parent_data = json.loads(json.dumps(THREE_STEPS))
    parent_data["name"] = "父脚本"
    parent_data["steps"] = [
        {
            "id": "s1",
            "name": "调用子脚本",
            "type": "sub_script",
            "params": {"script_id": child["id"]},
        }
    ]
    parent = core_client.post("/api/scripts", json={"name": "父脚本", "data": parent_data})
    assert parent.status_code == 200, parent.text
    parent_id = parent.json()["id"]

    blocked = core_client.delete(f"/api/scripts/{child['id']}")
    assert blocked.status_code == 409, blocked.text
    error = blocked.json()["error"]
    assert error["code"] == "CONFLICT"
    assert error["details"]["references"][0]["script_id"] == parent_id
    assert core_client.get(f"/api/scripts/{child['id']}").status_code == 200

    # 批量删除同一批里的父+子：引用方也在删除集合里，不应互相阻塞。
    bulk = core_client.post(
        "/api/scripts/bulk-delete", json={"ids": [child["id"], parent_id]}
    )
    assert bulk.status_code == 200, bulk.text
    assert bulk.json() == {"deleted": 2, "failed": []}
    assert core_client.get(f"/api/scripts/{child['id']}").status_code == 404


def test_delete_script(core_client) -> None:
    script = _create(core_client)
    deleted = core_client.delete(f"/api/scripts/{script['id']}")
    assert deleted.status_code == 200
    assert core_client.get(f"/api/scripts/{script['id']}").status_code == 404


# ---------------------------------------------------------------- 回收站
def test_trash_list_restore_and_purge(core_client) -> None:
    from app import config

    script = _create(core_client, name="回收站脚本")
    assert core_client.delete(f"/api/scripts/{script['id']}").status_code == 200

    listing = core_client.get("/api/scripts/trash?limit=50")
    assert listing.status_code == 200, listing.text
    body = listing.json()
    assert body["retention_days"] == 30
    item = next(entry for entry in body["items"] if entry["id"] == script["id"])
    assert item["name"] == "回收站脚本"
    assert item["step_count"] == script["step_count"]
    assert item["deleted_at"] and item["purge_at"]

    # active 列表不再包含已删脚本
    names = {entry["name"] for entry in core_client.get("/api/scripts?limit=500").json()["items"]}
    assert "回收站脚本" not in names

    restored = core_client.post(f"/api/scripts/{script['id']}/restore")
    assert restored.status_code == 200, restored.text
    assert restored.json()["id"] == script["id"]
    assert core_client.get(f"/api/scripts/{script['id']}").status_code == 200
    assert (config.scripts_dir() / f"{script['id']}.json").exists()
    assert not (config.scripts_dir() / ".trash" / f"{script['id']}.json").exists()

    # 已恢复的脚本不在回收站，重复恢复/多余 purge 应 404
    assert core_client.post(f"/api/scripts/{script['id']}/restore").status_code == 404
    assert core_client.delete(f"/api/scripts/{script['id']}/purge").status_code == 404


def test_purge_blocked_when_trashed_script_referenced(core_client) -> None:
    child = _create(core_client, name="回收站子脚本")
    parent_data = json.loads(json.dumps(THREE_STEPS))
    parent_data["name"] = "引用父脚本"
    parent_data["steps"] = [
        {
            "id": "s1",
            "name": "调用子脚本",
            "type": "sub_script",
            "params": {"script_id": child["id"]},
        }
    ]
    parent = core_client.post("/api/scripts", json={"name": "引用父脚本", "data": parent_data})
    assert parent.status_code == 200, parent.text

    # 被引用的子脚本不能直接删；先删父脚本再删子脚本，但父脚本在回收站仍引用子脚本
    assert core_client.delete(f"/api/scripts/{child['id']}").status_code == 409
    assert core_client.delete(f"/api/scripts/{parent.json()['id']}").status_code == 200
    assert core_client.delete(f"/api/scripts/{child['id']}").status_code == 200

    # 父脚本在回收站里仍引用子脚本：单独永久删除子脚本要拦住（恢复父脚本会产生悬空引用）
    blocked = core_client.delete(f"/api/scripts/{child['id']}/purge")
    assert blocked.status_code == 409, blocked.text
    assert blocked.json()["error"]["code"] == "CONFLICT"

    # 清空回收站 = 整批一起删：回收站内部的互相引用不阻塞
    emptied = core_client.post("/api/scripts/trash/empty")
    assert emptied.status_code == 200, emptied.text
    body = emptied.json()
    assert body["purged"] == 2
    assert body["failed"] == []


def test_purge_expired_trash(core_client) -> None:
    from datetime import UTC, datetime, timedelta

    from app import config
    from app.services import script_service

    script = _create(core_client, name="过期回收站脚本")
    assert core_client.delete(f"/api/scripts/{script['id']}").status_code == 200
    trash_path = config.scripts_dir() / ".trash" / f"{script['id']}.json"
    record = json.loads(trash_path.read_text(encoding="utf-8"))
    record["_deleted_at"] = (datetime.now(UTC) - timedelta(days=31)).isoformat(timespec="milliseconds")
    trash_path.write_text(json.dumps(record, ensure_ascii=False), encoding="utf-8")

    with db.session_scope() as session:
        purged = script_service.purge_expired_trash(session)
    assert purged >= 1
    assert not trash_path.exists()


def test_duplicate_script(core_client) -> None:
    script = _create(core_client)
    core_client.put(f"/api/scripts/{script['id']}", json={"data": THREE_STEPS})
    response = core_client.post(f"/api/scripts/{script['id']}/duplicate", json={"name": "副本A"})
    assert response.status_code == 200
    clone = response.json()
    assert clone["id"] != script["id"]
    assert clone["name"] == "副本A"
    assert clone["step_count"] == 3
    assert clone["data"]["name"] == "副本A"


def test_soft_delete_keeps_recording_link_until_purge(core_client) -> None:
    from app import config

    script = _create(core_client, name="待删脚本")
    with db.session_scope() as session:
        session.add(
            models.Recording(
                id="rec-link",
                name="关联录制",
                mode="web",
                serial="fake-1",
                status="stopped",
                script_id=script["id"],
            )
        )

    response = core_client.delete(f"/api/scripts/{script['id']}")

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["ok"] is True and body["id"] == script["id"]
    assert body["deleted_at"] and body["purge_at"]
    # 软删除：active 文件消失、回收站保留，录制关联先保留（恢复后继续可用）
    assert not (config.scripts_dir() / f"{script['id']}.json").exists()
    assert (config.scripts_dir() / ".trash" / f"{script['id']}.json").exists()
    with db.session_scope() as session:
        recording = session.get(models.Recording, "rec-link")
        assert recording is not None
        assert recording.script_id == script["id"]

    # 永久删除后才清空录制的软关联
    purged = core_client.delete(f"/api/scripts/{script['id']}/purge")
    assert purged.status_code == 200, purged.text
    with db.session_scope() as session:
        recording = session.get(models.Recording, "rec-link")
        assert recording is not None
        assert recording.script_id is None


def test_script_is_stored_as_json_file(core_client) -> None:
    """脚本以 JSON 文件为准：创建写文件、DB 不再有 scripts 行、删除删文件。"""
    from app import config
    from app.services import script_service

    created = _create(core_client, name="文件脚本")
    path = config.scripts_dir() / f"{created['id']}.json"
    assert path.exists()
    record = json.loads(path.read_text(encoding="utf-8"))
    assert record["id"] == created["id"]
    assert record["name"] == "文件脚本"
    assert record["data"]["name"] == "文件脚本"
    assert script_service.read_record(created["id"])["id"] == created["id"]

    with db.session_scope() as session:
        assert session.get(models.Script, created["id"]) is None

    assert core_client.delete(f"/api/scripts/{created['id']}").status_code == 200
    assert not path.exists()


def test_migrate_db_scripts_to_files(core_client) -> None:
    """旧 scripts 表一次性迁到 JSON 文件：文件出现、DB 行清空、接口能读到。"""
    from app import config
    from app.services import script_service

    with db.session_scope() as session:
        session.add(
            models.Script(
                id="legacy-script-1",
                name="旧库脚本",
                notes="迁移",
                schema_version=1,
                data=json.loads(json.dumps(THREE_STEPS)),
                source="manual",
            )
        )
    migrated = script_service.migrate_db_scripts_to_files()
    assert migrated >= 1
    path = config.scripts_dir() / "legacy-script-1.json"
    assert path.exists()
    record = json.loads(path.read_text(encoding="utf-8"))
    assert record["name"] == "旧库脚本"
    with db.session_scope() as session:
        assert session.get(models.Script, "legacy-script-1") is None
    detail = core_client.get("/api/scripts/legacy-script-1")
    assert detail.status_code == 200
    assert detail.json()["data"]["steps"]


def test_duplicate_without_body_uses_suffix(core_client) -> None:
    script = _create(core_client, name="原脚本")
    response = core_client.post(f"/api/scripts/{script['id']}/duplicate")
    assert response.status_code == 200
    assert response.json()["name"] == "原脚本 副本"


def test_export_attachment(core_client) -> None:
    script = _create(core_client, name="导出脚本")
    response = core_client.get(f"/api/scripts/{script['id']}/export")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("application/json")
    disposition = response.headers["content-disposition"]
    assert "attachment" in disposition
    assert "filename*=UTF-8''" in disposition
    exported = response.json()
    assert exported["name"] == "导出脚本"
    assert exported["steps"]


def test_import_json_body(core_client) -> None:
    payload = support.empty_script("导入脚本")
    response = core_client.post("/api/scripts/import", json={"data": payload})
    assert response.status_code == 200, response.text
    imported = response.json()
    assert imported["name"] == "导入脚本"
    assert imported["source"] == "imported"


def test_import_multipart_file(core_client) -> None:
    payload = support.empty_script("上传脚本")
    files = {"file": ("script.json", json.dumps(payload).encode("utf-8"), "application/json")}
    response = core_client.post("/api/scripts/import", files=files)
    assert response.status_code == 200, response.text
    assert response.json()["name"] == "上传脚本"


def test_import_invalid_json(core_client) -> None:
    files = {"file": ("bad.json", b"{not json", "application/json")}
    response = core_client.post("/api/scripts/import", files=files)
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"


def test_run_returns_503_when_runner_missing(core_client, monkeypatch) -> None:
    from app.api import scripts as scripts_api

    monkeypatch.setattr(scripts_api, "_runner_create_run", lambda: None)
    script = _create(core_client)
    response = core_client.post(f"/api/scripts/{script['id']}/run", json={"serial": "fake-1"})
    assert response.status_code == 503
    body = response.json()["error"]
    assert "run engine" in body["message"]
    assert body["details"]["reason"] == "runner_not_ready"


def test_run_delegates_to_runner(core_client, monkeypatch) -> None:
    from app.api import scripts as scripts_api

    captured: dict = {}

    def fake_create_run(script_id, serial=None, variables=None, debug=None):
        captured.update(script_id=script_id, serial=serial, variables=variables, debug=debug)
        return {"id": 11, "status": "queued", "device_serial": serial}

    monkeypatch.setattr(scripts_api, "_runner_create_run", lambda: fake_create_run)
    script = _create(core_client)
    response = core_client.post(
        f"/api/scripts/{script['id']}/run",
        json={"serial": "fake-1", "variables": {"a": "b"}, "debug": {"step_mode": True}},
    )
    assert response.status_code == 200, response.text
    assert captured["script_id"] == script["id"]
    assert captured["serial"] == "fake-1"
    assert captured["variables"] == {"a": "b"}
    assert captured["debug"] == {"step_mode": True}
    assert response.json()["id"] == 11


def test_run_missing_script_404(core_client, monkeypatch) -> None:
    from app.api import scripts as scripts_api

    monkeypatch.setattr(scripts_api, "_runner_create_run", lambda: None)
    response = core_client.post("/api/scripts/nope/run", json={})
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "NOT_FOUND"


# ---------------------------------------------------------------- 批量删除
def test_bulk_delete_scripts_partial_success_dedup_and_unlinks(core_client) -> None:
    first = _create(core_client, name="批量一")
    second = _create(core_client, name="批量二")
    with db.session_scope() as session:
        session.add(
            models.Recording(
                id="rec-bulk-links",
                name="批量关联录制",
                mode="web",
                serial="fake-1",
                status="stopped",
                script_id=first["id"],
            )
        )

    response = core_client.post(
        "/api/scripts/bulk-delete",
        json={"ids": [first["id"], second["id"], "missing-script", first["id"]]},
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["deleted"] == 2  # 去重后删除 2 个
    assert [(item["id"], item["code"]) for item in body["failed"]] == [
        ("missing-script", "NOT_FOUND")
    ]
    assert core_client.get(f"/api/scripts/{first['id']}").status_code == 404
    assert core_client.get(f"/api/scripts/{second['id']}").status_code == 404
    # 批量删除同样是软删除：录制关联保留到永久删除
    with db.session_scope() as session:
        recording = session.get(models.Recording, "rec-bulk-links")
        assert recording is not None
        assert recording.script_id == first["id"]
    trash = core_client.get("/api/scripts/trash?limit=10").json()
    assert trash["retention_days"] == 30
    assert {item["id"] for item in trash["items"]} >= {first["id"], second["id"]}


def test_bulk_delete_scripts_empty_list_is_400(core_client) -> None:
    response = core_client.post("/api/scripts/bulk-delete", json={"ids": []})
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "INVALID_ARGUMENT"


def test_bulk_delete_scripts_limit_200(core_client) -> None:
    response = core_client.post(
        "/api/scripts/bulk-delete", json={"ids": [f"s{i}" for i in range(201)]}
    )
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"


def test_list_scripts_filters_by_origin_recording(core_client) -> None:
    from app.services import script_service

    first = script_service.create_script_record(
        None,
        {**THREE_STEPS},
        name="分段A",
        source="mirror",
        origin_recording_id="rec-origin",
    )
    second = script_service.create_script_record(
        None,
        {**THREE_STEPS},
        name="分段B",
        source="mirror",
        origin_recording_id="rec-origin",
    )
    other = script_service.create_script_record(
        None,
        {**THREE_STEPS},
        name="别的录制",
        source="mirror",
        origin_recording_id="rec-other",
    )

    listed = core_client.get("/api/scripts", params={"origin_recording_id": "rec-origin"})
    assert listed.status_code == 200
    body = listed.json()
    assert body["total"] == 2
    assert {item["id"] for item in body["items"]} == {first["id"], second["id"]}
    assert all(item["origin_recording_id"] == "rec-origin" for item in body["items"])

    # 与关键字搜索叠加，且分页在过滤之后
    paged = core_client.get(
        "/api/scripts",
        params={"origin_recording_id": "rec-origin", "limit": 1, "offset": 1},
    ).json()
    assert paged["total"] == 2
    assert len(paged["items"]) == 1
    assert paged["items"][0]["id"] in {first["id"], second["id"]}
    assert core_client.get("/api/scripts", params={"origin_recording_id": "none"}).json()["total"] == 0
    assert other["id"] not in {item["id"] for item in body["items"]}


# ---------------------------------------------------------------- 脚本 id 生成（契约 §7.2）
def _fake_uuid(hex_value: str):
    """构造假 uuid4 返回值：_new_id() 只用 .hex[:SCRIPT_ID_HEX_LEN]。"""
    import types

    return types.SimpleNamespace(hex=hex_value)


def test_new_duplicate_import_script_ids_are_12_hex(core_client) -> None:
    """新建 / 复制 / 导入（都走 HTTP 接口）的 id 都是 12 位小写十六进制。"""
    from app.services.script_service import SCRIPT_ID_HEX_LEN

    assert SCRIPT_ID_HEX_LEN == 12

    created = _create(core_client, name="新 id 脚本")
    duplicate = core_client.post(f"/api/scripts/{created['id']}/duplicate")
    assert duplicate.status_code == 200, duplicate.text
    imported = core_client.post(
        "/api/scripts/import", json={"data": support.empty_script("导入 id 脚本")}
    )
    assert imported.status_code == 200, imported.text

    ids = [created["id"], duplicate.json()["id"], imported.json()["id"]]
    assert all(_NEW_ID_RE.fullmatch(script_id) for script_id in ids)
    assert len(set(ids)) == 3
    # 12 位 id 仍是 <id>.json 文件名：详情能正常读回。
    assert core_client.get(f"/api/scripts/{ids[1]}").status_code == 200


def test_new_id_retries_until_unused(core_client, monkeypatch) -> None:
    """候选 id 与 active 脚本冲突时重试：前两次命中已有 id，第三次才落盘，且不覆盖原文件。"""
    from app import config
    from app.services import script_service

    existing = _create(core_client, name="被撞 id 脚本")
    existing_path = config.scripts_dir() / f"{existing['id']}.json"
    original_content = existing_path.read_text(encoding="utf-8")

    fresh_id = "c0ffee123456"
    calls = {"count": 0}

    def fake_uuid4():
        calls["count"] += 1
        if calls["count"] <= 2:
            return _fake_uuid(existing["id"] + "0" * (32 - len(existing["id"])))
        return _fake_uuid(fresh_id + "0" * (32 - len(fresh_id)))

    monkeypatch.setattr(script_service.uuid, "uuid4", fake_uuid4)
    created = _create(core_client, name="重试后新脚本")

    assert calls["count"] == 3
    assert created["id"] == fresh_id
    assert _NEW_ID_RE.fullmatch(created["id"])
    # 原脚本文件未被覆盖：内容逐字节一致、详情仍是原名，新脚本是另一个文件。
    assert existing_path.read_text(encoding="utf-8") == original_content
    assert core_client.get(f"/api/scripts/{existing['id']}").json()["name"] == "被撞 id 脚本"
    assert (config.scripts_dir() / f"{fresh_id}.json").exists()


def test_new_id_skips_ids_in_trash(core_client, monkeypatch) -> None:
    """回收站里的 id 也算冲突：候选与已软删除脚本撞 id 时跳过。"""
    from app import config
    from app.services import script_service

    trashed = _create(core_client, name="回收站占用 id")
    assert core_client.delete(f"/api/scripts/{trashed['id']}").status_code == 200
    assert (config.scripts_dir() / ".trash" / f"{trashed['id']}.json").exists()

    fresh_id = "5eed00000001"
    calls = {"count": 0}

    def fake_uuid4():
        calls["count"] += 1
        if calls["count"] == 1:
            return _fake_uuid(trashed["id"] + "0" * (32 - len(trashed["id"])))
        return _fake_uuid(fresh_id + "0" * (32 - len(fresh_id)))

    monkeypatch.setattr(script_service.uuid, "uuid4", fake_uuid4)
    created = _create(core_client, name="回收站后新脚本")

    assert calls["count"] == 2
    assert created["id"] == fresh_id
    # 回收站文件原样保留，没有被新脚本覆盖。
    assert (config.scripts_dir() / ".trash" / f"{trashed['id']}.json").exists()


def test_legacy_32_hex_script_id_still_works(core_client) -> None:
    """旧版 32 位十六进制 id 永久有效（零迁移）：列表 / 详情 / PUT / sub_script 引用照常。"""
    from app import config

    legacy_id = "0123456789abcdef0123456789abcdef"
    stamp = models.now_iso()
    record = {
        "id": legacy_id,
        "name": "旧 id 脚本",
        "notes": "",
        "source": "manual",
        "origin_recording_id": None,
        "schema_version": 1,
        "created_at": stamp,
        "updated_at": stamp,
        "project_id": None,
        "enabled": True,
        "disabled_reason": "",
        "data": support.empty_script("旧 id 脚本"),
    }
    path = config.scripts_dir() / f"{legacy_id}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(record, ensure_ascii=False), encoding="utf-8")

    listed = core_client.get("/api/scripts")
    assert listed.status_code == 200, listed.text
    assert legacy_id in {item["id"] for item in listed.json()["items"]}

    detail = core_client.get(f"/api/scripts/{legacy_id}")
    assert detail.status_code == 200, detail.text
    assert detail.json()["name"] == "旧 id 脚本"

    updated = core_client.put(f"/api/scripts/{legacy_id}", json={"name": "旧 id 改名"})
    assert updated.status_code == 200, updated.text
    assert updated.json()["id"] == legacy_id
    assert (config.scripts_dir() / f"{legacy_id}.json").exists()

    # 新脚本（12 位 id）可以正常引用旧 id 子脚本：校验不报缺失，删除被引用时照常 409。
    parent_data = support.empty_script("引用旧 id 的父脚本")
    parent_data["steps"] = [
        {
            "id": "s1",
            "name": "调用旧 id 子脚本",
            "type": "sub_script",
            "params": {"script_id": legacy_id},
        }
    ]
    parent = core_client.post(
        "/api/scripts", json={"name": "引用旧 id 的父脚本", "data": parent_data}
    )
    assert parent.status_code == 200, parent.text
    assert _NEW_ID_RE.fullmatch(parent.json()["id"])
    validated = core_client.post("/api/scripts/validate", json={"data": parent_data})
    assert validated.status_code == 200
    assert all(item["code"] != "sub_script_missing" for item in validated.json()["warnings"])

    blocked = core_client.delete(f"/api/scripts/{legacy_id}")
    assert blocked.status_code == 409, blocked.text
    assert blocked.json()["error"]["details"]["references"][0]["script_id"] == parent.json()["id"]
