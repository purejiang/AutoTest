"""v0.5.1 运行报表查询层：缺口/降采样/分页/快照/覆盖/缓存/导出同口径。"""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from app import config
from app.artifacts import artifact_row
from app.db import session_scope
from app.models import Run, RunEvent, StepResult
from app.report import builder, query


def T(sec: int) -> str:
    return (datetime(2026, 12, 24, tzinfo=UTC) + timedelta(seconds=sec)).isoformat(
        timespec="milliseconds"
    )


def _write_jsonl(path: Path, rows: list[dict[str, Any]]) -> None:
    path.write_text(
        "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows),
        encoding="utf-8",
    )


def seed_timeline_run(
    run_id: int,
    *,
    legacy: bool = False,
    status: str = "failed",
    metrics_points: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """构造一份覆盖各层的运行数据与产物。"""
    root = config.artifacts_dir()
    (root / "metrics").mkdir(parents=True, exist_ok=True)
    (root / "device_state").mkdir(parents=True, exist_ok=True)
    (root / "network").mkdir(parents=True, exist_ok=True)
    (root / "logcat").mkdir(parents=True, exist_ok=True)
    (root / f"run_{run_id}").mkdir(parents=True, exist_ok=True)
    paths: dict[str, Path] = {}

    with session_scope() as db:
        db.add(
            Run(
                id=run_id,
                script_name="report-query",
                device_serial="device-1",
                status=status,
                started_at=T(0),
                ended_at=T(60),
                created_at=T(0),
            )
        )
    with session_scope() as db:
        db.add_all(
            [
                StepResult(
                    id=run_id * 100 + 1,
                    run_id=run_id,
                    step_id="s1",
                    step_name="step-1",
                    step_type="click",
                    step_index=0,
                    status="passed",
                    started_at=T(0),
                    ended_at=T(20),
                ),
                StepResult(
                    id=run_id * 100 + 2,
                    run_id=run_id,
                    step_id="s2",
                    step_name="step-2",
                    step_type="assert",
                    step_index=1,
                    status="failed",
                    started_at=T(20),
                    ended_at=T(40),
                    error={"code": "ASSERT_FAILED", "message": "bad"},
                ),
            ]
        )
        db.add(
            RunEvent(
                run_id=run_id,
                seq=1,
                type="capture_summary",
                payload={
                    "run_id": run_id,
                    "serial": "device-1",
                    "channels": {
                        "logcat": {"started": True, "lines": 3},
                        "network": {"started": True, "record_count": 4},
                        "device_state": {"started": True, "samples": 4},
                        "metrics": {"started": not legacy, "samples": 0},
                    },
                    "errors": [],
                },
            )
        )
        if not legacy:
            metric_rows = metrics_points if metrics_points is not None else [
                {"ts": T(0), "metric": "app_fps", "value": 60.0, "unit": "fps", "source": "surfaceflinger", "dims": {"package": "com.app"}},
                {"ts": T(5), "metric": "app_fps", "value": 58.0, "unit": "fps", "source": "surfaceflinger", "dims": {"package": "com.app"}},
                {"ts": T(5), "metric": "app_janky_pct", "value": 1.5, "unit": "%", "source": "surfaceflinger", "dims": {"package": "com.app"}},
                {"ts": T(10), "metric": "app_fps", "value": 0.0, "unit": "fps", "source": "surfaceflinger", "dims": {"package": "com.app"}},
                {"ts": T(15), "metric": "app_fps", "value": None, "unit": "fps", "source": "surfaceflinger", "reason": "unsupported", "dims": {}},
                {"ts": T(25), "metric": "app_fps", "value": 55.0, "unit": "fps", "source": "surfaceflinger", "dims": {"package": "com.app"}},
                {"ts": T(30), "metric": "app_fps", "value": None, "unit": "fps", "source": "surfaceflinger", "reason": "sample_failed", "dims": {}},
                {"ts": T(35), "metric": "app_fps", "value": 55.0, "unit": "fps", "source": "surfaceflinger", "dims": {"package": "com.app"}},
                {"ts": T(1), "metric": "mirror_fps", "value": 59.8, "unit": "fps", "source": "mirror", "dims": {"session_id": "sess-1", "max_fps": 60}},
                {"ts": T(2), "metric": "mirror_fps", "value": 59.9, "unit": "fps", "source": "mirror", "dims": {"session_id": "sess-1", "max_fps": 60}},
                {"ts": T(26), "metric": "mirror_fps", "value": None, "unit": "fps", "source": "mirror", "reason": "no_session", "dims": {}},
                {"ts": T(31), "metric": "mirror_fps", "value": 58.0, "unit": "fps", "source": "mirror", "dims": {"session_id": "sess-2", "max_fps": 60}},
            ]
            p = root / "metrics" / f"metrics_device-1_run{run_id}.jsonl"
            _write_jsonl(p, metric_rows)
            paths["metrics"] = p
            db.add(
                artifact_row(
                    run_id=run_id,
                    kind="metrics",
                    name="metrics device-1",
                    path=p,
                    meta={
                        "serial": "device-1",
                        "samples": len(metric_rows),
                        "app_fps_samples": sum(1 for r in metric_rows if r["metric"] == "app_fps"),
                        "mirror_fps_samples": sum(1 for r in metric_rows if r["metric"] == "mirror_fps"),
                        "app_fps_interval_s": 5,
                        "mirror_fps_interval_s": 1,
                        "started_at": T(0),
                    },
                )
            )

        ds_rows = [
            {"ts": T(0), "trigger": "start", "storage": {"free_kb": 64000, "used_kb": 180000, "use_pct": 74}, "network": {"type": "wifi", "airplane": False}, "battery": {"level": 86, "charging": True}, "device": {"model": "Pixel 9", "android": "16", "sdk": 36}, "app": {"package": "com.app", "pss_kb": 1000, "rss_kb": 2000, **({} if not legacy else {"fps": 50.0, "janky_pct": 2.0})}},
            {"ts": T(12), "trigger": "interval", "storage": None, "network": {"type": "mobile", "airplane": False}, "battery": {"level": 84, "charging": True}, "app": {"package": "com.app", "pss_kb": 1100, "rss_kb": 2100, **({} if not legacy else {"fps": 48.0, "janky_pct": 3.0})}},
            {"ts": T(22), "trigger": "step_fail", "storage": None, "network": {"type": "mobile", "airplane": False}, "battery": {"level": 80, "charging": False}, "app": {"package": "com.app", "pss_kb": 1200, "rss_kb": 2200}, "step_result_id": run_id * 100 + 2},
            {"ts": T(50), "trigger": "end", "storage": {"free_kb": 63000, "used_kb": 181000, "use_pct": 75}, "network": {"type": "mobile", "airplane": False}, "battery": {"level": 78, "charging": False}, "app": {"package": "com.app", "pss_kb": 900, "rss_kb": 1900}},
        ]
        p = root / "device_state" / f"device_state_device-1_run{run_id}.jsonl"
        _write_jsonl(p, ds_rows)
        paths["device_state"] = p
        db.add(
            artifact_row(
                run_id=run_id,
                kind="device_state",
                name="device state device-1",
                path=p,
                meta={"serial": "device-1", "samples": len(ds_rows), "interval_s": 10, "started_at": T(0)},
            )
        )

        net_rows = [
            {"ts": T(3), "host": "api.example.com", "port": 443, "scheme": "https", "result": "ok", "duration_ms": 12},
            {"ts": T(8), "host": "cdn.example.com", "port": 443, "scheme": "https", "result": "fail", "duration_ms": 50},
            {"ts": T(23), "host": "api.example.com", "port": 443, "scheme": "https", "result": "ok", "duration_ms": 20},
            {"ts": T(60), "host": "edge.example.com", "port": 443, "scheme": "https", "result": "ok", "duration_ms": 5},
        ]
        p = root / "network" / f"network_device-1_run{run_id}.jsonl"
        _write_jsonl(p, net_rows)
        paths["network"] = p
        db.add(
            artifact_row(
                run_id=run_id,
                kind="network",
                name="network device-1",
                path=p,
                meta={"serial": "device-1", "record_count": len(net_rows), "domain_count": 3, "started_at": T(0)},
            )
        )

        # 设备本地时间故意与后端接收时间不同（跨时区），验证按 received_at 归窗。
        log_lines = [
            "12-24 08:00:03.000  100  200 I Tag: first",
            "    at com.example.Stack.line1",
            "12-24 08:00:24.000  100  200 E Tag: second",
        ]
        log_path = root / "logcat" / f"logcat_device-1_run{run_id}.log"
        log_path.write_text("\n".join(log_lines) + "\n", encoding="utf-8")
        paths["logcat"] = log_path
        meta: dict[str, Any] = {"serial": "device-1", "lines": 3, "started_at": T(0)}
        if not legacy:
            idx_path = log_path.with_suffix(".idx.jsonl")
            _write_jsonl(
                idx_path,
                [
                    {"line": 0, "received_at": T(3), "offset": 0},
                    {"line": 2, "received_at": T(24), "offset": len(log_lines[0].encode("utf-8")) + 1 + len(log_lines[1].encode("utf-8")) + 1},
                ],
            )
            paths["logcat_index"] = idx_path
            meta["index_path"] = str(idx_path)
            meta["index_lines"] = 2
        db.add(
            artifact_row(
                run_id=run_id,
                kind="logcat",
                name="logcat device-1",
                path=log_path,
                meta=meta,
            )
        )

        shot1 = root / f"run_{run_id}" / "000_15_shot1.png"
        shot1.write_bytes(b"\x89PNG\r\n\x1a\n" + b"x" * 10)
        paths["shot1"] = shot1
        shot1_row = artifact_row(
            run_id=run_id,
            kind="screenshot",
            name="shot1",
            path=shot1,
            meta={"step_id": "s1", "captured_at": T(15)},
        )
        shot1_row.created_at = T(15)
        db.add(shot1_row)
        shot2 = root / f"run_{run_id}" / "000_28_shot2.png"
        shot2.write_bytes(b"\x89PNG\r\n\x1a\n" + b"y" * 10)
        paths["shot2"] = shot2
        shot2_row = artifact_row(
            run_id=run_id,
            kind="screenshot",
            name="shot2",
            path=shot2,
            meta={"step_id": "s2"},
        )
        shot2_row.created_at = T(28)
        db.add(shot2_row)
    query.invalidate(run_id)
    return paths


# ================================================================ 单元测试
def test_series_gaps_zero_and_downsample_preserve_peaks(temp_db) -> None:
    points = [
        {"ts": T(i), "at": float(i), "metric": "app_fps", "value": value, "unit": "fps", "source": "surfaceflinger", "dims": {"package": "com.app"}, "reason": None}
        for i, value in enumerate([60.0, 60.0, 0.0, 59.0, 59.0, 58.0, 57.0, 56.0, 55.0, 54.0, 53.0, 99.0, 52.0, 51.0, 50.0, 49.0])
    ]
    plain = query.build_series(points, "app_fps", interval_s=None, buckets=3)
    values = [p["value"] for p in plain["points"]]
    assert 0.0 in values  # 真实 0 不是缺口
    assert 99.0 in values  # 尖峰保留
    assert plain["gaps"] == []

    # 间隔超阈值导致断线，且降采样不跨缺口连线
    spaced = [
        {"ts": T(0), "at": 0.0, "metric": "app_fps", "value": 60.0, "unit": "fps", "dims": {}, "reason": None, "source": "surfaceflinger"},
        {"ts": T(8), "at": 8.0, "metric": "app_fps", "value": 50.0, "unit": "fps", "dims": {}, "reason": None, "source": "surfaceflinger"},
        {"ts": T(9), "at": 9.0, "metric": "app_fps", "value": 55.0, "unit": "fps", "dims": {}, "reason": None, "source": "surfaceflinger"},
    ]
    gapped = query.build_series(spaced, "app_fps", interval_s=1)
    assert gapped["gaps"] == [{"start": T(0), "end": T(8), "reason": "gap"}]

    with_null = [
        {"ts": T(0), "at": 0.0, "metric": "app_fps", "value": 60.0, "unit": "fps", "dims": {}, "reason": None, "source": "surfaceflinger"},
        {"ts": T(5), "at": 5.0, "metric": "app_fps", "value": None, "unit": "fps", "dims": {}, "reason": "unsupported", "source": "surfaceflinger"},
        {"ts": T(10), "at": 10.0, "metric": "app_fps", "value": 55.0, "unit": "fps", "dims": {}, "reason": None, "source": "surfaceflinger"},
    ]
    result = query.build_series(with_null, "app_fps", interval_s=5)
    assert len(result["points"]) == 2  # null 点不进曲线点集
    assert result["gaps"][0]["reason"] == "unsupported"

    # 连续 6 个 unsupported null（间隔 5s）必须合并为 1 个完整缺口，不能两两切成 3 段。
    consecutive_nulls = [
        {
            "ts": T(5 * i),
            "at": float(5 * i),
            "metric": "app_fps",
            "value": None,
            "unit": "fps",
            "source": "surfaceflinger",
            "dims": {"package": "com.app"},
            "reason": "unsupported",
        }
        for i in range(6)
    ]
    merged = query.build_series(consecutive_nulls, "app_fps", interval_s=5)
    assert merged["points"] == []
    assert merged["gaps"] == [{"start": T(0), "end": T(25), "reason": "unsupported"}]

    # 相邻 null 的 reason 变化时拆成不同缺口；中间隔了有效点也不跨段合并。
    mixed = consecutive_nulls[:2] + [
        {**consecutive_nulls[2], "reason": "sample_failed"},
    ] + [
        {
            "ts": T(30),
            "at": 30.0,
            "metric": "app_fps",
            "value": 60.0,
            "unit": "fps",
            "source": "surfaceflinger",
            "dims": {"package": "com.app"},
            "reason": None,
        },
        {**consecutive_nulls[4], "ts": T(40), "at": 40.0},
    ]
    mixed_res = query.build_series(mixed, "app_fps", interval_s=5)
    assert mixed_res["gaps"] == [
        {"start": T(0), "end": T(5), "reason": "unsupported"},
        {"start": T(10), "end": T(10), "reason": "sample_failed"},
        {"start": T(30), "end": T(40), "reason": "unsupported"},
    ]


def test_query_timeline_full_windows_and_evidence(temp_db) -> None:
    seed_timeline_run(101)
    res = query.query_timeline(101)
    assert res["selection"]["kind"] == "full"
    assert res["selection"]["clipped"] is False
    app = [p for p in res["series"]["app_fps"]["points"]]
    assert 0.0 in [p["value"] for p in app]
    assert any(g["reason"] == "unsupported" for g in res["series"]["app_fps"]["gaps"])
    assert any(g["reason"] == "sample_failed" for g in res["series"]["app_fps"]["gaps"])
    assert any(g["reason"] == "no_session" for g in res["series"]["mirror_fps"]["gaps"])
    # 半开区间 [0, 60)：t=60 的边界连接记录不落入
    assert res["evidence"]["network"]["total"] == 3
    assert res["layers"]["app_fps"]["state"] == "available"
    assert res["layers"]["network"]["state"] == "available"
    assert res["layers"]["logcat"]["state"] == "available"
    assert res["evidence"]["logcat"]["coverage"] == "indexed"
    assert res["nodes"]["failures"] and res["nodes"]["failures"][0]["step_id"] == "s2"
    assert res["nodes"]["screenshots"] and len(res["nodes"]["screenshots"]) == 2
    assert res["nodes"]["network_switches"] == [{"ts": T(12), "from": "wifi", "to": "mobile"}]
    assert res["nodes"]["network_density"]
    # 截图近似时间标记
    assert res["nodes"]["screenshots"][0]["approx"] is False
    assert res["nodes"]["screenshots"][1]["approx"] is True

    # 选中 [10, 30)：日志按 received_at 归窗（设备本地时间 08:xx 不干扰）
    win = query.query_timeline(101, from_ts=T(10), to_ts=T(30), kind="bucket", layers="metrics,logcat,device_state,network,screenshots")
    assert win["selection"]["clipped"] is False
    assert win["evidence"]["logcat"]["total"] == 1
    assert "second" in win["evidence"]["logcat"]["items"][0]["raw"]
    # 跨时区设备时间与接收时间解耦；续行跟随首行 received_at 归窗
    early = query.query_timeline(101, from_ts=T(0), to_ts=T(20), layers="logcat")
    assert early["evidence"]["logcat"]["total"] == 1
    assert "first" in early["evidence"]["logcat"]["items"][0]["raw"]
    assert "at com.example.Stack.line1" in early["evidence"]["logcat"]["items"][0]["raw"]
    assert win["evidence"]["network"]["total"] == 1
    assert win["evidence"]["network"]["items"][0]["host"] == "api.example.com"
    assert [s["artifact_id"] for s in win["evidence"]["screenshots"]] == [5, 6]
    assert query.query_timeline(101, from_ts=T(40), to_ts=T(60), layers="screenshots")["evidence"]["screenshots"] == []
    # 快照取 [10,30) 起点前最近样本（t=0），age_ms=10000，device 跨样本回溯
    snap = win["evidence"]["device_state"]["snapshot"]
    assert snap["sample_ts"] == T(0)
    assert snap["age_ms"] == 10000
    assert snap["in_window"] is False
    assert snap["device"]["model"] == "Pixel 9"
    assert [c["ts"] for c in win["evidence"]["device_state"]["changes"]] == [T(12), T(22)]

    # 分页与筛选
    paged = query.query_timeline(101, logcat_limit=1, network_limit=1)
    assert paged["evidence"]["logcat"]["total"] == 2
    assert paged["evidence"]["logcat"]["next_cursor"] == "1"
    assert paged["evidence"]["network"]["total"] == 3
    assert paged["evidence"]["network"]["next_cursor"] == "1"
    filtered = query.query_timeline(101, network_host="api.example", network_result="ok")
    assert filtered["evidence"]["network"]["total"] == 2
    assert query.query_timeline(101, logcat_q="FIRST")["evidence"]["logcat"]["items"][0]["match"] is True


def test_clip_range_cache_and_invalidation(temp_db) -> None:
    seed_timeline_run(102)
    clipped = query.query_timeline(102, from_ts="2026-12-23T00:00:00.000+00:00", to_ts="2026-12-25T00:00:00.000+00:00")
    assert clipped["selection"]["clipped"] is True
    assert clipped["selection"]["start"] == T(0)
    assert clipped["selection"]["end"] == T(60)
    assert 102 in query._CACHE
    query.invalidate(102)
    assert 102 not in query._CACHE


def test_legacy_run_fallbacks_and_five_layer_states(temp_db) -> None:
    seed_timeline_run(103, legacy=True)
    res = query.query_timeline(103)
    # 旧运行无 metrics：app_fps 从 device_state 的 app.fps 兜底
    assert res["layers"]["app_fps"]["reason"] == "fallback_device_state"
    assert [p["value"] for p in res["series"]["app_fps"]["points"]] == [50.0, 48.0]
    assert res["layers"]["mirror_fps"]["state"] == "not_enabled"
    # 旧日志无索引 → 整份提供，不用时区假设硬切
    assert res["evidence"]["logcat"]["coverage"] == "full"
    assert res["evidence"]["logcat"]["total"] == 2  # 首行 + 续行合并
    win = query.query_timeline(103, from_ts=T(40), to_ts=T(60))
    assert win["evidence"]["logcat"]["total"] == 2
    assert win["layers"]["app_fps"]["state"] == "empty"


def test_metrics_layers_error_and_empty_states(temp_db) -> None:
    seed_timeline_run(
        104,
        metrics_points=[
            {"ts": T(0), "metric": "app_fps", "value": None, "unit": "fps", "source": "surfaceflinger", "reason": "unsupported", "dims": {}},
            {"ts": T(1), "metric": "mirror_fps", "value": None, "unit": "fps", "source": "mirror", "reason": "no_session", "dims": {}},
        ],
    )
    res = query.query_timeline(104)
    assert res["layers"]["app_fps"]["state"] == "unsupported"
    assert res["layers"]["mirror_fps"]["state"] == "empty"
    assert res["layers"]["mirror_fps"]["reason"] == "no_session"


def test_export_and_report_share_metrics_summary(temp_db) -> None:
    seed_timeline_run(105)
    res = query.query_timeline(105)
    report = builder.build_report(105, include_video=False)
    with session_scope() as db:
        row = db.get(builder.Report, report["report_id"])
        assert row is not None
    import zipfile

    with zipfile.ZipFile(report["path"]) as archive:
        payload = json.loads(archive.read("steps.json").decode("utf-8"))
        html = archive.read("index.html").decode("utf-8")
    assert "<script" not in html.lower()
    summary = payload["metrics"]["app_fps"]
    expected = query.metrics_summary_from_artifacts(
        [artifact for artifact in query.load_run_rows(105)[1]]
    )
    assert summary == expected["app_fps"]
    assert payload["environment"]["app"]["fps"] == summary["fps"]
    assert payload["environment"]["app"]["fps_avg"] == summary["fps_avg"]
    assert payload["environment"]["app"]["janky_pct"] == 1.5
    # 报表环境卡与查询层曲线同源：报表曲线中的最大值等于导出摘要的 max
    assert max(p["value"] for p in res["series"]["app_fps"]["points"] if p["value"] is not None) == summary["max"]


def test_query_timeline_steps_timing_and_legacy_fallback(temp_db) -> None:
    seed_timeline_run(106)
    legacy_steps = query.query_timeline(106)["steps"]
    assert len(legacy_steps) == 2
    assert all(item["timing"] is None for item in legacy_steps)

    s1_id = 106 * 100 + 1
    valid_timing = {
        "before_wait_ms": 300,
        "exec_ms": 1200,
        "after_wait_ms": 200,
        "exec_ended_at": "2026-12-24T00:00:01.200Z",
    }
    with session_scope() as db:
        row = db.get(StepResult, s1_id)
        assert row is not None
        row.output = {"timing": valid_timing}
    query.invalidate(106)
    step1 = next(
        item for item in query.query_timeline(106)["steps"] if item["step_result_id"] == s1_id
    )
    assert step1["timing"] == {
        **valid_timing,
        "exec_ended_at": query.iso_ms(valid_timing["exec_ended_at"]),
    }

    # 字段缺失 / 非数值 / 非法 ISO 一律降级为 None，不影响报表查询。
    for bad in (
        {"before_wait_ms": 1, "exec_ms": 2, "exec_ended_at": T(1)},
        {"before_wait_ms": "abc", "exec_ms": 2, "after_wait_ms": 1, "exec_ended_at": T(1)},
        {**valid_timing, "after_wait_ms": True},
        {**valid_timing, "exec_ended_at": "not-a-date"},
    ):
        with session_scope() as db:
            row = db.get(StepResult, s1_id)
            assert row is not None
            row.output = {"timing": bad}
        query.invalidate(106)
        step1 = next(
            item
            for item in query.query_timeline(106)["steps"]
            if item["step_result_id"] == s1_id
        )
        assert step1["timing"] is None


def test_window_steps_overlap_uses_full_window_with_before_wait(temp_db) -> None:
    """缩放窗口落在节点前置等待段内（started_at 之前）时，该节点仍应出现在 steps[] 中。"""
    seed_timeline_run(107)
    s1_id = 107 * 100 + 1
    with session_scope() as db:
        row = db.get(StepResult, s1_id)
        assert row is not None
        row.started_at = T(10)
        row.ended_at = T(15)
        row.output = {
            "timing": {
                "before_wait_ms": 2000,
                "exec_ms": 4000,
                "after_wait_ms": 1000,
                "exec_ended_at": T(14),
            }
        }
    query.invalidate(107)

    def iso(sec: float) -> str:
        return (datetime(2026, 12, 24, tzinfo=UTC) + timedelta(seconds=sec)).isoformat()

    # 完整窗口为 [8s, 15s]；查询窗口 [8.2s, 9.2s] 完全落在前置等待内、started_at(10s) 之前。
    res = query.query_timeline(107, from_ts=iso(8.2), to_ts=iso(9.2), layers="steps")
    ids = [item["step_result_id"] for item in res["steps"]]
    assert s1_id in ids

    # 查询窗口在前置等待开始之前（[6s, 7.5s]）则不包含该步骤。
    res_before = query.query_timeline(107, from_ts=iso(6), to_ts=iso(7.5), layers="steps")
    assert s1_id not in [item["step_result_id"] for item in res_before["steps"]]
