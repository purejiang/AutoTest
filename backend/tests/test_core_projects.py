"""项目（脚本归属）+ 脚本级禁用（契约 §2.2 / §7.2 / §7.3 / §7.8，v0.4.0 Phase 1）。

覆盖：
- 项目 CRUD（重名 409、非空删除 409 / move_to 迁移）；
- 脚本信封 project_id / enabled / disabled_reason 的读写、默认值、旧文件兼容；
- 列表与 facets 的 project_id / enabled 维度；
- 运行预检：禁用根脚本 422、引用禁用子脚本 422，且都不创建 Run；
- duplicate 继承项目、import 默认未归类、回收站恢复保留归属与启停、录制转脚本可指定项目。
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

import tests.test_core_support as support
from app import config, db, models
from app.services import project_service, script_service

core_client = support.core_client


# ---------------------------------------------------------------- 工具
def _project(client, name: str, **fields) -> dict:
    response = client.post("/api/projects", json={"name": name, **fields})
    assert response.status_code == 200, response.text
    return response.json()


def _script(client, name: str, *, project_id: str | None = None, notes: str = "") -> dict:
    body: dict = {"name": name, "notes": notes}
    if project_id is not None:
        body["project_id"] = project_id
    response = client.post("/api/scripts", json=body)
    assert response.status_code == 200, response.text
    return response.json()


def _script_path(script_id: str) -> Path:
    return config.scripts_dir() / f"{script_id}.json"


def _read_file(script_id: str) -> dict:
    return json.loads(_script_path(script_id).read_text(encoding="utf-8"))


def _patch_file(script_id: str, **fields) -> None:
    path = _script_path(script_id)
    record = json.loads(path.read_text(encoding="utf-8"))
    record.update(fields)
    path.write_text(json.dumps(record, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    script_service.forget_record_cache()


def _ids(client, **params) -> list[str]:
    response = client.get("/api/scripts", params=params)
    assert response.status_code == 200, response.text
    return [item["id"] for item in response.json()["items"]]


def _sub_script_step(child_id: str, step_id: str = "s-sub", *, enabled: bool = True) -> dict:
    return {
        "id": step_id,
        "name": "调用子脚本",
        "type": "sub_script",
        "enabled": enabled,
        "params": {"script_id": child_id, "variables": {}},
    }


def _set_steps(client, script_id: str, steps: list[dict]) -> None:
    detail = client.get(f"/api/scripts/{script_id}").json()
    data = {**detail["data"], "steps": steps}
    response = client.put(f"/api/scripts/{script_id}", json={"data": data})
    assert response.status_code == 200, response.text


def _run_count() -> int:
    with db.session_scope() as session:
        from sqlalchemy import func, select

        return int(session.execute(select(func.count()).select_from(models.Run)).scalar() or 0)


# ---------------------------------------------------------------- 项目 CRUD
def test_project_crud_and_name_uniqueness(core_client) -> None:
    k5 = _project(core_client, "K5", color="cyan", notes="一款游戏")
    assert k5["id"].startswith("p_") and len(k5["id"]) == 14
    assert (k5["color"], k5["notes"]) == ("cyan", "一款游戏")
    assert k5["created_at"] and k5["updated_at"]

    # 重名（大小写不敏感）→ 409
    dup = core_client.post("/api/projects", json={"name": "k5"})
    assert dup.status_code == 409
    assert dup.json()["error"]["code"] == "CONFLICT"

    blank = core_client.post("/api/projects", json={"name": "   "})
    assert blank.status_code == 400
    assert blank.json()["error"]["code"] == "INVALID_ARGUMENT"

    bad_color = core_client.post("/api/projects", json={"name": "X", "color": "red"})
    assert bad_color.status_code == 400

    zeta = _project(core_client, "zeta")
    alpha = _project(core_client, "alpha")
    listed = core_client.get("/api/projects").json()
    assert listed["total"] == 3
    assert [item["name"] for item in listed["items"]] == ["alpha", "K5", "zeta"]

    assert core_client.get(f"/api/projects/{k5['id']}").json()["name"] == "K5"
    assert core_client.get("/api/projects/p_doesnotexist").status_code == 404

    # 改名 / 颜色 / 备注：没传的字段不变
    renamed = core_client.put(f"/api/projects/{zeta['id']}", json={"name": "Zeta!"})
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["name"] == "Zeta!"
    assert renamed.json()["color"] == ""
    renamed_again = core_client.put(f"/api/projects/{zeta['id']}", json={"color": "amber", "notes": "n"})
    assert (renamed_again.json()["color"], renamed_again.json()["name"]) == ("amber", "Zeta!")
    assert core_client.put(f"/api/projects/{zeta['id']}", json={"name": "alpha"}).status_code == 409

    # 空项目可直接删；删后 404
    assert core_client.delete(f"/api/projects/{alpha['id']}").json()["ok"] is True
    assert core_client.get(f"/api/projects/{alpha['id']}").status_code == 404
    assert core_client.get("/api/projects").json()["total"] == 2


def test_delete_non_empty_project_requires_move_to_and_migrates_members(core_client) -> None:
    k5 = _project(core_client, "K5")
    other = _project(core_client, "其他")
    a = _script(core_client, "A", project_id=k5["id"])
    b = _script(core_client, "B", project_id=k5["id"])
    _script(core_client, "C")

    blocked = core_client.delete(f"/api/projects/{k5['id']}")
    assert blocked.status_code == 409
    assert blocked.json()["error"]["details"]["count"] == 2
    assert core_client.get("/api/projects").json()["total"] == 2  # 没删掉

    self_move = core_client.delete(f"/api/projects/{k5['id']}", params={"move_to": k5["id"]})
    assert self_move.status_code == 400
    unknown_move = core_client.delete(f"/api/projects/{k5['id']}", params={"move_to": "p_nope"})
    assert unknown_move.status_code == 404

    moved = core_client.delete(f"/api/projects/{k5['id']}", params={"move_to": other["id"]})
    assert moved.status_code == 200, moved.text
    assert moved.json() == {"ok": True, "id": k5["id"], "moved": 2, "failed": []}
    assert core_client.get(f"/api/scripts/{a['id']}").json()["project_id"] == other["id"]
    assert core_client.get(f"/api/scripts/{b['id']}").json()["project_id"] == other["id"]
    assert _read_file(a["id"])["project_id"] == other["id"]

    # move_to=none → 全部变成未归类
    unassigned = core_client.delete(f"/api/projects/{other['id']}", params={"move_to": "none"})
    assert unassigned.json()["moved"] == 2
    assert core_client.get(f"/api/scripts/{a['id']}").json()["project_id"] is None
    assert _ids(core_client, project_id="none") and a["id"] in _ids(core_client, project_id="none")


def test_projects_file_is_hand_editable_and_missing_project_means_unassigned(core_client) -> None:
    k5 = _project(core_client, "K5")
    a = _script(core_client, "A", project_id=k5["id"])
    path = project_service.projects_path()
    assert path.name == ".projects.json"
    assert json.loads(path.read_text(encoding="utf-8"))["projects"][0]["name"] == "K5"
    # 注册表不是脚本：脚本草稿/列表/引用检查都不会把它当成脚本文件。
    assert [record["id"] for record in script_service._records()] == [a["id"]]
    assert core_client.get("/api/scripts").json()["total"] == 1

    # 手改：脚本指向一个不存在的项目 → 读取仍返回原值，但筛选 / facets 按未归类处理。
    _patch_file(a["id"], project_id="p_000000000000")
    assert core_client.get(f"/api/scripts/{a['id']}").json()["project_id"] == "p_000000000000"
    assert _ids(core_client, project_id="none") == [a["id"]]
    facets = core_client.get("/api/scripts/facets").json()
    assert facets["projects"][-1] == {"project_id": None, "name": "未归类", "count": 1}
    assert facets["projects"][0] == {"project_id": k5["id"], "name": "K5", "count": 0}

    # 注册表损坏：不崩溃，按空项目处理；下一次写入才覆盖。
    path.write_text("{broken", encoding="utf-8")
    project_service.forget_registry_cache()
    assert core_client.get("/api/projects").json()["total"] == 0
    assert core_client.get("/api/scripts").status_code == 200
    _project(core_client, "重建")
    assert [item["name"] for item in core_client.get("/api/projects").json()["items"]] == ["重建"]


# ---------------------------------------------------------------- 脚本 × 项目 / 启停
def test_script_envelope_fields_defaults_and_validation(core_client) -> None:
    k5 = _project(core_client, "K5")
    created = _script(core_client, "归入项目", project_id=k5["id"])
    assert created["project_id"] == k5["id"]
    assert created["enabled"] is True and created["disabled_reason"] == ""
    stored = _read_file(created["id"])
    assert stored["project_id"] == k5["id"] and stored["enabled"] is True
    assert "project_id" not in stored["data"] and "enabled" not in stored["data"]

    unknown = core_client.post("/api/scripts", json={"name": "x", "project_id": "p_nope"})
    assert unknown.status_code == 422
    assert unknown.json()["error"]["details"]["field"] == "project_id"

    # 旧文件没有这些字段：按未归类 + 启用处理
    legacy = _script(core_client, "旧脚本")
    record = _read_file(legacy["id"])
    for key in ("project_id", "enabled", "disabled_reason"):
        record.pop(key)
    _script_path(legacy["id"]).write_text(json.dumps(record, ensure_ascii=False), encoding="utf-8")
    script_service.forget_record_cache()
    fetched = core_client.get(f"/api/scripts/{legacy['id']}").json()
    assert fetched["project_id"] is None and fetched["enabled"] is True
    # 只有显式 false 才是禁用
    _patch_file(legacy["id"], enabled="no")
    assert core_client.get(f"/api/scripts/{legacy['id']}").json()["enabled"] is True


def test_update_metadata_explicit_null_and_updated_at_untouched(core_client) -> None:
    k5 = _project(core_client, "K5")
    script = _script(core_client, "脚本", project_id=k5["id"])
    before = core_client.get(f"/api/scripts/{script['id']}").json()["updated_at"]

    # 只改启停 / 归属：不改 updated_at（「最近修改」仍指内容改动）
    disabled = core_client.put(f"/api/scripts/{script['id']}", json={"enabled": False, "disabled_reason": "已过期"})
    assert disabled.status_code == 200, disabled.text
    assert disabled.json()["enabled"] is False
    assert disabled.json()["disabled_reason"] == "已过期"
    assert disabled.json()["updated_at"] == before

    # 没传的字段不改；显式 null = 移到未归类
    still = core_client.put(f"/api/scripts/{script['id']}", json={"project_id": None}).json()
    assert still["project_id"] is None
    assert still["enabled"] is False and still["disabled_reason"] == "已过期"

    re_enabled = core_client.put(f"/api/scripts/{script['id']}", json={"enabled": True}).json()
    assert re_enabled["enabled"] is True and re_enabled["disabled_reason"] == ""
    assert re_enabled["updated_at"] == before

    # 内容修改照旧刷新 updated_at
    renamed = core_client.put(f"/api/scripts/{script['id']}", json={"name": "新名字"}).json()
    assert renamed["name"] == "新名字" and renamed["updated_at"] != before

    # 空更新 → 400；未知项目 → 422 且记录不变
    assert core_client.put(f"/api/scripts/{script['id']}", json={}).status_code == 400
    bad = core_client.put(f"/api/scripts/{script['id']}", json={"project_id": "p_nope"})
    assert bad.status_code == 422
    assert core_client.get(f"/api/scripts/{script['id']}").json()["project_id"] is None


def test_list_and_facets_filter_by_project_and_enabled(core_client) -> None:
    k5 = _project(core_client, "K5")
    lyj = _project(core_client, "lyj")
    a = _script(core_client, "K5 登录", project_id=k5["id"])
    b = _script(core_client, "K5 进服", project_id=k5["id"])
    c = _script(core_client, "lyj 实名", project_id=lyj["id"])
    d = _script(core_client, "散脚本")
    core_client.put(f"/api/scripts/{b['id']}", json={"enabled": False, "disabled_reason": "被全流程取代"})

    assert set(_ids(core_client, project_id=k5["id"])) == {a["id"], b["id"]}
    assert _ids(core_client, project_id=lyj["id"]) == [c["id"]]
    assert _ids(core_client, project_id="none") == [d["id"]]
    assert set(_ids(core_client, enabled="false")) == {b["id"]}
    assert set(_ids(core_client, enabled="true")) == {a["id"], c["id"], d["id"]}
    assert _ids(core_client, project_id=k5["id"], enabled="true") == [a["id"]]
    assert _ids(core_client, project_id="none", enabled="false") == []

    # 分页前生效：project_id + limit=1 的 total 是项目内总数
    paged = core_client.get("/api/scripts", params={"project_id": k5["id"], "limit": 1}).json()
    assert paged["total"] == 2 and len(paged["items"]) == 1

    assert core_client.get("/api/scripts", params={"project_id": "p_nope"}).status_code == 404
    assert core_client.get("/api/scripts", params={"enabled": "maybe"}).status_code == 400

    facets = core_client.get("/api/scripts/facets").json()
    assert facets["total"] == 4
    assert facets["projects"] == [
        {"project_id": k5["id"], "name": "K5", "count": 2},
        {"project_id": lyj["id"], "name": "lyj", "count": 1},
        {"project_id": None, "name": "未归类", "count": 1},
    ]
    assert facets["enabled"] == {"on": 3, "off": 1}

    # 选了项目 K5：启停计数在 K5 内（on 1 / off 1）；启停维度不限定项目
    only_k5 = core_client.get("/api/scripts/facets", params={"project_id": k5["id"]}).json()
    assert only_k5["enabled"] == {"on": 1, "off": 1}
    assert only_k5["total"] == 2
    only_off = core_client.get("/api/scripts/facets", params={"enabled": "false"}).json()
    assert [item["count"] for item in only_off["projects"]] == [1, 0, 0]
    assert only_off["total"] == 1
    both = core_client.get("/api/scripts/facets", params={"project_id": k5["id"], "enabled": "false"}).json()
    assert both["total"] == 1


def test_bulk_update_moves_and_toggles_with_per_item_failures(core_client) -> None:
    k5 = _project(core_client, "K5")
    lyj = _project(core_client, "lyj")
    a = _script(core_client, "A", project_id=k5["id"])
    b = _script(core_client, "B", project_id=k5["id"])

    result = core_client.post(
        "/api/scripts/bulk-update",
        json={"ids": [a["id"], b["id"], a["id"], "missing"], "project_id": lyj["id"], "enabled": False},
    )
    assert result.status_code == 200, result.text
    body = result.json()
    assert body["updated"] == 2
    assert [item["id"] for item in body["failed"]] == ["missing"]
    assert body["failed"][0]["code"] == "NOT_FOUND"
    for item in (a, b):
        fetched = core_client.get(f"/api/scripts/{item['id']}").json()
        assert fetched["project_id"] == lyj["id"] and fetched["enabled"] is False

    # 没有任何字段 → 422；未知项目 → 422 且一条都不改
    assert core_client.post("/api/scripts/bulk-update", json={"ids": [a["id"]]}).status_code == 422
    assert core_client.post("/api/scripts/bulk-update", json={"ids": []}).status_code == 422
    bad = core_client.post("/api/scripts/bulk-update", json={"ids": [a["id"]], "project_id": "p_nope"})
    assert bad.status_code == 422
    assert core_client.get(f"/api/scripts/{a['id']}").json()["project_id"] == lyj["id"]

    # 批量启用 + 显式 null 归属
    undone = core_client.post(
        "/api/scripts/bulk-update", json={"ids": [a["id"], b["id"]], "project_id": None, "enabled": True}
    ).json()
    assert undone == {"updated": 2, "failed": []}
    assert set(_ids(core_client, project_id="none")) == {a["id"], b["id"]}


def test_duplicate_import_and_trash_keep_or_reset_project_and_enabled(core_client) -> None:
    k5 = _project(core_client, "K5")
    source = _script(core_client, "原脚本", project_id=k5["id"])
    core_client.put(f"/api/scripts/{source['id']}", json={"enabled": False, "disabled_reason": "旧版"})

    # 复制：同项目、启用
    clone = core_client.post(f"/api/scripts/{source['id']}/duplicate").json()
    assert clone["project_id"] == k5["id"] and clone["enabled"] is True and clone["disabled_reason"] == ""

    # 导出的是脚本本体（不含归属 / 启停），导入后未归类 + 启用
    exported = core_client.get(f"/api/scripts/{source['id']}/export").json()
    assert "project_id" not in exported and "enabled" not in exported
    imported = core_client.post("/api/scripts/import", json={"data": exported}).json()
    assert imported["project_id"] is None and imported["enabled"] is True

    # 回收站：恢复后保留归属与启停
    core_client.delete(f"/api/scripts/{source['id']}")
    restored = core_client.post(f"/api/scripts/{source['id']}/restore").json()
    assert restored["project_id"] == k5["id"]
    assert restored["enabled"] is False and restored["disabled_reason"] == "旧版"


def test_recording_to_script_accepts_project(core_client) -> None:
    k5 = _project(core_client, "K5")
    with db.session_scope() as session:
        session.add(
            models.Recording(
                id="rec_proj",
                name="录制",
                mode="web",
                serial="fake-1",
                status="stopped",
                event_count=1,
            )
        )
        session.add(
            models.RecordingEvent(
                recording_id="rec_proj",
                seq=1,
                kind="tap",
                payload={"x": 100, "y": 200, "duration_ms": 0},
            )
        )

    ok = core_client.post("/api/recordings/rec_proj/to_script", json={"name": "录制脚本", "project_id": k5["id"]})
    assert ok.status_code == 200, ok.text
    script_id = ok.json()["script_id"]
    assert core_client.get(f"/api/scripts/{script_id}").json()["project_id"] == k5["id"]

    bad = core_client.post("/api/recordings/rec_proj/to_script", json={"project_id": "p_nope"})
    assert bad.status_code == 422
    plain = core_client.post("/api/recordings/rec_proj/to_script", json={"name": "未归类"}).json()
    assert core_client.get(f"/api/scripts/{plain['script_id']}").json()["project_id"] is None


# ---------------------------------------------------------------- 运行预检
@pytest.fixture()
def engine_never_starts(monkeypatch):
    """让「通过预检」的运行在占用设备这一步被挡下：不真的启动引擎线程，也不留 Run 行。

    这样断言很干净：422 VALIDATION_ERROR = 被预检拦下；409 DEVICE_BUSY = 已通过预检。
    """
    from app.api import runs as runs_api
    from app.errors import ApiError

    def _busy(serial: str, purpose: str, ref_id: Any) -> None:
        raise ApiError("DEVICE_BUSY", f"device busy: {serial}", {"serial": serial, "purpose": purpose})

    monkeypatch.setattr(runs_api.engine, "acquire", _busy)


def _passed_preflight(response) -> bool:
    assert response.status_code in (409, 422), response.text
    return response.status_code == 409 and response.json()["error"]["code"] == "DEVICE_BUSY"


def test_disabled_script_cannot_run_and_creates_no_run(core_client, engine_never_starts) -> None:
    script = _script(core_client, "禁用的脚本")
    assert _passed_preflight(core_client.post("/api/runs", json={"script_id": script["id"], "serial": "fake-1"}))

    core_client.put(f"/api/scripts/{script['id']}", json={"enabled": False, "disabled_reason": "流程已下线"})

    response = core_client.post("/api/runs", json={"script_id": script["id"], "serial": "fake-1"})
    assert response.status_code == 422, response.text
    error = response.json()["error"]
    assert error["code"] == "VALIDATION_ERROR"
    assert error["details"]["reason"] == "script_disabled"
    assert error["details"]["disabled_reason"] == "流程已下线"
    assert "流程已下线" in error["message"]
    assert _run_count() == 0

    # 快捷运行入口同样拦截（它转调同一个 create_run）
    blocked = core_client.post(f"/api/scripts/{script['id']}/run", json={"serial": "fake-1"})
    assert blocked.status_code == 422
    assert blocked.json()["error"]["details"]["reason"] == "script_disabled"

    # 重新启用后预检放行
    core_client.put(f"/api/scripts/{script['id']}", json={"enabled": True})
    assert _passed_preflight(core_client.post("/api/runs", json={"script_id": script["id"], "serial": "fake-1"}))
    assert _run_count() == 0


def test_parent_referencing_disabled_sub_script_is_blocked(core_client, engine_never_starts) -> None:
    child = _script(core_client, "子脚本")
    parent = _script(core_client, "父脚本")
    _set_steps(core_client, parent["id"], [_sub_script_step(child["id"])])

    # 子脚本禁用前：通过预检
    assert _passed_preflight(core_client.post("/api/runs", json={"script_id": parent["id"], "serial": "fake-1"}))

    core_client.put(f"/api/scripts/{child['id']}", json={"enabled": False, "disabled_reason": "暂缓"})

    # 校验接口只给 warning，不报 error
    detail = core_client.get(f"/api/scripts/{parent['id']}").json()
    validation = core_client.post("/api/scripts/validate", json={"data": detail["data"]}).json()
    assert validation["valid"] is True
    assert [item["code"] for item in validation["warnings"]] == ["sub_script_disabled"]

    blocked = core_client.post("/api/runs", json={"script_id": parent["id"], "serial": "fake-1"})
    assert blocked.status_code == 422, blocked.text
    details = blocked.json()["error"]["details"]
    assert details["disabled_sub_scripts"] == [
        {
            "script_id": parent["id"],
            "script_name": "父脚本",
            "step_id": "s-sub",
            "step_name": "调用子脚本",
            "disabled_script_id": child["id"],
            "disabled_script_name": "子脚本",
            "disabled_reason": "暂缓",
        }
    ]
    assert "子脚本（节点 s-sub）" in blocked.json()["error"]["message"]
    assert _run_count() == 0

    # 禁用的节点不参与预检：去掉这个引用后放行
    _set_steps(core_client, parent["id"], [_sub_script_step(child["id"], enabled=False)])
    assert _passed_preflight(core_client.post("/api/runs", json={"script_id": parent["id"], "serial": "fake-1"}))


def test_nested_disabled_reference_is_reported_with_the_direct_caller(core_client, engine_never_starts) -> None:
    leaf = _script(core_client, "叶子")
    middle = _script(core_client, "中间")
    root = _script(core_client, "根")
    _set_steps(core_client, middle["id"], [_sub_script_step(leaf["id"], "m-sub")])
    _set_steps(core_client, root["id"], [_sub_script_step(middle["id"], "r-sub")])
    core_client.put(f"/api/scripts/{leaf["id"]}", json={"enabled": False})

    blocked = core_client.post("/api/runs", json={"script_id": root["id"], "serial": "fake-1"})
    assert blocked.status_code == 422
    reported = blocked.json()["error"]["details"]["disabled_sub_scripts"]
    assert [(item["script_id"], item["step_id"]) for item in reported] == [(middle["id"], "m-sub")]
