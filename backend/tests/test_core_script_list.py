"""脚本列表的服务端筛选 / 排序 / facets / 记录缓存（契约 §7.2，v0.4.0 Phase 0）。

重点验证两件事：
- 筛选与排序都在**分页之前**生效（脚本多了以后 chip 数字与翻页结果才可信）；
- 结果桶用的是后端运行状态词汇（succeeded/partial/failed/aborted/…），不是前端臆造的 done/error。
"""

from __future__ import annotations

import json
import os
from datetime import UTC, datetime, timedelta
from pathlib import Path

import tests.test_core_support as support
from app import config, db, models
from app.run_status import TERMINAL_RUN_STATUSES
from app.services import script_service

core_client = support.core_client


def _create(client, name: str, *, notes: str = "") -> dict:
    response = client.post("/api/scripts", json={"name": name, "notes": notes})
    assert response.status_code == 200, response.text
    return response.json()


def _script_path(script_id: str) -> Path:
    return config.scripts_dir() / f"{script_id}.json"


def _patch_file(script_id: str, **fields) -> None:
    """绕过服务层直接改脚本文件（模拟手改 / 旧文件），并让时间戳一定不同以覆盖缓存 key。"""
    path = _script_path(script_id)
    record = json.loads(path.read_text(encoding="utf-8"))
    record.update(fields)
    path.write_text(json.dumps(record, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    stamp = path.stat().st_mtime_ns
    os.utime(path, ns=(stamp + 1_000_000, stamp + 1_000_000))
    script_service.forget_record_cache()


def _insert_run(run_id: int, script_id: str, status: str, *, started_at: str) -> None:
    with db.session_scope() as session:
        session.add(
            models.Run(
                id=run_id,
                script_id=script_id,
                script_name="run",
                device_serial="fake-1",
                status=status,
                started_at=started_at,
                created_at=started_at,
                ended_at=started_at if status in TERMINAL_RUN_STATUSES else None,
            )
        )


def _ids(response) -> list[str]:
    assert response.status_code == 200, response.text
    return [item["id"] for item in response.json()["items"]]


# ---------------------------------------------------------------- 筛选在分页之前
def test_source_filter_applies_before_pagination(core_client) -> None:
    imported = [_create(core_client, f"导入{i}") for i in range(3)]
    for item in imported:
        _patch_file(item["id"], source="imported")
    manual = [_create(core_client, f"手动{i}") for i in range(2)]

    page1 = core_client.get("/api/scripts", params={"source": "imported", "limit": 2, "offset": 0})
    ids1 = _ids(page1)
    assert page1.json()["total"] == 3
    assert len(ids1) == 2
    assert set(ids1) <= {item["id"] for item in imported}

    page2 = core_client.get("/api/scripts", params={"source": "imported", "limit": 2, "offset": 2})
    ids2 = _ids(page2)
    assert len(ids2) == 1
    assert not set(ids2) & set(ids1)
    assert set(ids1 + ids2) == {item["id"] for item in imported}
    assert not set(ids1 + ids2) & {item["id"] for item in manual}

    # 来源与搜索叠加，且大小写不敏感的关键词仍按 name/notes 匹配。
    both = core_client.get("/api/scripts", params={"source": "imported", "query": "导入1"})
    assert [item["name"] for item in both.json()["items"]] == ["导入1"]
    assert both.json()["total"] == 1


def test_result_filter_uses_backend_run_statuses(core_client) -> None:
    stamp = "2026-12-01T00:00:00.000000+00:00"
    ok = _create(core_client, "成功")
    part = _create(core_client, "部分")
    failed = _create(core_client, "失败")
    aborted = _create(core_client, "中止")
    stopped = _create(core_client, "停止")
    _create(core_client, "从未运行")
    active = _create(core_client, "运行中")
    _insert_run(1, ok["id"], "succeeded", started_at=stamp)
    _insert_run(2, part["id"], "partial", started_at=stamp)
    _insert_run(3, failed["id"], "failed", started_at=stamp)
    _insert_run(4, aborted["id"], "aborted", started_at=stamp)
    _insert_run(5, stopped["id"], "stopped", started_at=stamp)
    _insert_run(6, active["id"], "running", started_at=stamp)

    def names(result: str) -> set[str]:
        return {item["name"] for item in core_client.get("/api/scripts", params={"result": result}).json()["items"]}

    assert names("success") == {"成功"}
    assert names("partial") == {"部分"}
    assert names("failed") == {"失败", "中止", "停止"}
    assert names("draft") == {"从未运行"}
    # 活跃态不属于任何结果桶，只出现在「全部」里。
    everything = {item["name"] for item in core_client.get("/api/scripts").json()["items"]}
    assert {"成功", "部分", "失败", "中止", "停止", "从未运行", "运行中"} <= everything

    # 结果筛选与分页：total 是命中数，不是整页数。
    paged = core_client.get("/api/scripts", params={"result": "failed", "limit": 2})
    assert paged.json()["total"] == 3
    assert len(paged.json()["items"]) == 2


def test_unknown_filter_and_sort_are_rejected(core_client) -> None:
    for params in ({"source": "recorded"}, {"result": "done"}, {"sort": "name_desc"}):
        response = core_client.get("/api/scripts", params=params)
        assert response.status_code == 400, params
        assert response.json()["error"]["code"] == "INVALID_ARGUMENT"
    assert core_client.get("/api/scripts", params={"source": "restored"}).status_code == 200


# ---------------------------------------------------------------- 排序
def test_sort_by_name_updated_and_last_run(core_client) -> None:
    cherry = _create(core_client, "cherry")
    apple = _create(core_client, "Apple")
    banana = _create(core_client, "banana")
    stamp = "2026-12-01T00:00:00.000000+00:00"
    _insert_run(10, banana["id"], "succeeded", started_at=stamp)
    _insert_run(11, apple["id"], "failed", started_at="2026-12-02T00:00:00.000000+00:00")
    _patch_file(
        banana["id"],
        updated_at="2026-01-01T00:00:00.000000+00:00",
        created_at="2026-01-01T00:00:00.000000+00:00",
    )

    by_name = _ids(core_client.get("/api/scripts", params={"sort": "name"}))
    assert by_name == [apple["id"], banana["id"], cherry["id"]]

    asc = _ids(core_client.get("/api/scripts", params={"sort": "updated_asc"}))
    assert asc[0] == banana["id"]
    desc = _ids(core_client.get("/api/scripts", params={"sort": "updated_desc"}))
    assert desc[0] == asc[-1]
    assert desc == list(reversed(asc))

    # 最近运行越新越靠前；从未运行的排最后。
    last_run = _ids(core_client.get("/api/scripts", params={"sort": "last_run_desc"}))
    assert last_run == [apple["id"], banana["id"], cherry["id"]]
    # 默认排序不变（updated_desc）。
    assert _ids(core_client.get("/api/scripts")) == desc


def test_sort_by_recent_usage_count(core_client) -> None:
    never = _create(core_client, "从未运行")
    old_heavy = _create(core_client, "很久以前常用")
    recent_light = _create(core_client, "最近偶尔用")
    recent_heavy = _create(core_client, "最近最常用")
    now = datetime.now(UTC)

    def stamp(days_ago: int) -> str:
        return (now - timedelta(days=days_ago)).isoformat(timespec="milliseconds")

    # 窗口外（40 天前）的运行次数不计入最近常用。
    for index in range(5):
        _insert_run(100 + index, old_heavy["id"], "succeeded", started_at=stamp(40))
    _insert_run(110, recent_light["id"], "succeeded", started_at=stamp(10))
    _insert_run(111, recent_heavy["id"], "succeeded", started_at=stamp(1))
    _insert_run(112, recent_heavy["id"], "failed", started_at=stamp(2))

    usage = _ids(core_client.get("/api/scripts", params={"sort": "usage_desc"}))
    assert usage == [recent_heavy["id"], recent_light["id"], old_heavy["id"], never["id"]]

    # 同次数按最近运行时间倒序：同为 1 次时，越新越靠前。
    tie_a = _create(core_client, "同次数较旧")
    tie_b = _create(core_client, "同次数较新")
    _insert_run(120, tie_a["id"], "succeeded", started_at=stamp(5))
    _insert_run(121, tie_b["id"], "succeeded", started_at=stamp(1))
    usage_ties = _ids(core_client.get("/api/scripts", params={"sort": "usage_desc"}))
    assert usage_ties.index(tie_b["id"]) < usage_ties.index(tie_a["id"])

    # usage_desc 也在分页之前生效；与 enabled 等筛选叠加。
    page = core_client.get(
        "/api/scripts",
        params={"sort": "usage_desc", "enabled": "true", "limit": 1, "offset": 0},
    )
    assert page.status_code == 200, page.text
    assert page.json()["items"][0]["id"] == recent_heavy["id"]
    assert page.json()["total"] == 6


# ---------------------------------------------------------------- facets
def test_facets_count_each_dimension_under_the_other_filters(core_client) -> None:
    stamp = "2026-12-01T00:00:00.000000+00:00"
    manual_ok = _create(core_client, "手动成功")
    manual_never = _create(core_client, "手动草稿")
    imported_ok = _create(core_client, "导入成功")
    imported_failed = _create(core_client, "导入失败")
    _patch_file(imported_ok["id"], source="imported")
    _patch_file(imported_failed["id"], source="imported")
    _insert_run(20, manual_ok["id"], "succeeded", started_at=stamp)
    _insert_run(21, imported_ok["id"], "succeeded", started_at=stamp)
    _insert_run(22, imported_failed["id"], "failed", started_at=stamp)

    everything = core_client.get("/api/scripts/facets").json()
    assert everything["total"] == 4
    assert everything["results"] == {"success": 2, "partial": 0, "failed": 1, "draft": 1}
    assert everything["sources"] == {
        "manual": 2,
        "mirror": 0,
        "physical": 0,
        "imported": 2,
        "restored": 0,
    }

    # 选了来源=manual：结果 chip 的数字是 manual 集合内的计数（success 1 / draft 1）。
    only_manual = core_client.get("/api/scripts/facets", params={"source": "manual"}).json()
    assert only_manual["total"] == 2
    assert only_manual["results"] == {"success": 1, "partial": 0, "failed": 0, "draft": 1}

    # 选了结果=success：来源 chip 的数字是 success 集合内的计数（manual 1 / imported 1）。
    only_success = core_client.get("/api/scripts/facets", params={"result": "success"}).json()
    assert only_success["sources"]["manual"] == 1
    assert only_success["sources"]["imported"] == 1
    assert only_success["total"] == 2

    # 两个维度叠加：total 就是点下去列表会返回的条数。
    both = core_client.get(
        "/api/scripts/facets", params={"source": "imported", "result": "success"}
    ).json()
    assert both["total"] == 1
    listed = core_client.get("/api/scripts", params={"source": "imported", "result": "success"})
    assert [item["id"] for item in listed.json()["items"]] == [imported_ok["id"]]
    assert manual_never["id"] not in {item["id"] for item in listed.json()["items"]}

    # facets 同样遵守搜索词，并拒绝未知参数。
    searched = core_client.get("/api/scripts/facets", params={"query": "草稿"}).json()
    assert searched["total"] == 1
    assert searched["results"]["draft"] == 1
    assert core_client.get("/api/scripts/facets", params={"result": "done"}).status_code == 400


# ---------------------------------------------------------------- 摘要字段 / 分批 / 缓存
def test_list_items_carry_summary_counts(core_client) -> None:
    parent = _create(core_client, "父脚本")
    child = _create(core_client, "子脚本")
    data = parent["data"]
    data["variables"] = {"account": "a", "password": "b"}
    data["steps"].append(
        {
            "id": "s-sub",
            "name": "调用子脚本",
            "type": "sub_script",
            "params": {"script_id": child["id"], "variables": {}},
        }
    )
    data["steps"].append({"id": "s-wait", "name": "等待", "type": "wait", "params": {"mode": "sleep", "ms": 100}})
    response = core_client.put(f"/api/scripts/{parent['id']}", json={"data": data})
    assert response.status_code == 200, response.text
    assert response.json()["variable_count"] == 2
    assert response.json()["sub_script_count"] == 1

    item = next(
        entry for entry in core_client.get("/api/scripts").json()["items"] if entry["id"] == parent["id"]
    )
    assert (item["step_count"], item["variable_count"], item["sub_script_count"]) == (3, 2, 1)
    plain = next(
        entry for entry in core_client.get("/api/scripts").json()["items"] if entry["id"] == child["id"]
    )
    assert (plain["variable_count"], plain["sub_script_count"]) == (0, 0)


def test_last_runs_are_chunked_for_large_script_sets(core_client, monkeypatch) -> None:
    monkeypatch.setattr(script_service, "_LAST_RUN_CHUNK", 2)
    scripts = [_create(core_client, f"批量{i}") for i in range(5)]
    stamp = "2026-12-01T00:00:00.000000+00:00"
    for index, script in enumerate(scripts):
        _insert_run(100 + index, script["id"], "succeeded", started_at=stamp)
    listed = core_client.get("/api/scripts", params={"result": "success", "limit": 50})
    assert listed.json()["total"] == 5
    assert all(item["last_run"] and item["last_run"]["status"] == "succeeded" for item in listed.json()["items"])


def test_record_cache_reuses_parsed_records_and_sees_external_edits(core_client) -> None:
    script = _create(core_client, "缓存")
    path = _script_path(script["id"])

    first = script_service._read_record(path)
    second = script_service._read_record(path)
    assert first is second  # 未改动：命中缓存，不重新解析

    # 对外副本可修改，且不会污染缓存。
    mutable = script_service.read_record(script["id"])
    mutable["name"] = "被改坏的副本"
    assert script_service._read_record(path)["name"] == "缓存"

    # 手改文件（mtime 变化）后立刻可见。
    _patch_file(script["id"], name="手改后的名字")
    assert script_service._read_record(path)["name"] == "手改后的名字"
    assert core_client.get(f"/api/scripts/{script['id']}").json()["name"] == "手改后的名字"

    # 删除后不再返回；损坏文件不缓存、只告警跳过。
    path.write_text("{not json", encoding="utf-8")
    assert script_service._read_record(path) is None
    assert core_client.get("/api/scripts").json()["total"] == 0
