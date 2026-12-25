"""v0.5.0 报告环境聚合：设备状态解析、时间线、环境摘要、节点状态、HTML/SVG、steps.json 与 junit。"""

from __future__ import annotations

import json
import re
import zipfile
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from xml.etree import ElementTree as ET

import pytest
from sqlalchemy import select

from app import config
from app.db import session_scope
from app.models import Artifact, Run, StepResult
from app.report import timeline
from app.report.builder import (
    _EVENT_LABELS,
    _KIND_LABELS,
    _environment_summary,
    _evidence_view,
    _junit_xml,
    _memory_curve,
    _node_event_view,
    _report_cards,
    _report_chart,
    _step_device_states,
    _unassigned_view,
    build_report,
)
from app.report.timeline import build_timeline, read_device_state

BOX = datetime(2026, 12, 23, 9, 0, 0, tzinfo=UTC)


@pytest.fixture()
def report_env(tmp_path, temp_db):
    config.reset_to_defaults()
    data_dir = tmp_path / "data"
    config.set_file_layer({"runtime.data_dir": str(data_dir)})
    yield data_dir
    config.reset_to_defaults()


# ================================================================ 夹具 / 小工具
def _iso(value: datetime) -> str:
    return value.astimezone(UTC).isoformat(timespec="milliseconds")


def _local_clock(value: datetime) -> str:
    return value.astimezone().strftime("%H:%M:%S")


def _write_jsonl(path: Path, records: list[dict[str, Any] | str]) -> Path:
    lines = [
        record if isinstance(record, str) else json.dumps(record, ensure_ascii=False)
        for record in records
    ]
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return path


def _read_entries(tmp_path: Path, records: list[dict[str, Any] | str]) -> list[dict[str, Any]]:
    path = _write_jsonl(tmp_path / "device_state.jsonl", records)
    return read_device_state(path)


def _state_record(ts: datetime, trigger: str = "interval", **fields: Any) -> dict[str, Any]:
    return {"ts": _iso(ts), "trigger": trigger, **fields}


def _storage(
    used: int | None,
    free: int | None,
    *,
    total: int | None = 244000000,
    pct: int | None = 74,
) -> dict[str, Any]:
    data: dict[str, Any] = {}
    if used is not None:
        data["used_kb"] = used
    if free is not None:
        data["free_kb"] = free
    if total is not None:
        data["total_kb"] = total
    if pct is not None:
        data["use_pct"] = pct
    return data


def _net(ntype: str, *, airplane: bool = False, mobile: bool = True) -> dict[str, Any]:
    return {"type": ntype, "airplane": airplane, "mobile_data": mobile, "proxy": None}


def _default_device_records(failed_id: int) -> list[dict[str, Any]]:
    return [
        _state_record(
            BOX,
            "start",
            storage=_storage(180000000, 65536000),
            network=_net("wifi"),
            battery={"level": 86, "charging": True},
            device={"model": "Xiaomi 15", "android": "16", "sdk": 36},
        ),
        _state_record(
            BOX + timedelta(seconds=1),
            "interval",
            storage=_storage(180001000, 65535000),
            network=_net("wifi"),
            battery={"level": 85},
        ),
        _state_record(
            BOX + timedelta(seconds=2, milliseconds=500),
            "interval",
            storage=_storage(180500000, 65486000),
            network=_net("mobile"),
            battery={"level": 84},
        ),
        _state_record(
            BOX + timedelta(seconds=3),
            "interval",
            storage=_storage(180500000, 65486000),
            network=_net("mobile"),
            battery={"level": 84},
        ),
        _state_record(
            BOX + timedelta(seconds=4),
            "interval",
            storage=_storage(181000000, 65436000),
            network=_net("mobile"),
            battery={"level": 82},
        ),
        _state_record(
            BOX + timedelta(seconds=4, milliseconds=700),
            "step_fail",
            step_id="s2",
            node_address="2",
            step_result_id=failed_id,
            storage=_storage(181500000, 65386000),
            network=_net("mobile"),
            battery={"level": 80},
        ),
        _state_record(
            BOX + timedelta(seconds=5),
            "end",
            storage=_storage(182000000, 65336000),
            network=_net("wifi"),
            battery={"level": 79},
        ),
    ]


def _seed_state_report(
    tmp_path: Path,
    *,
    run_id: int = 31,
    records: list[dict[str, Any]] | Any = None,
    interval_s: int | None = 10,
    artifact_name: str = "device state fake-1",
) -> dict[str, Any]:
    """运行 0..6s：s1 passed [0,2) / s2 failed [2,4) / s3 skipped [4,6)；运行级 device_state artifact。"""
    path = tmp_path / f"device_state_{run_id}.jsonl"
    with session_scope() as db:
        db.add(
            Run(
                id=run_id,
                script_id="sc1",
                script_name="设备状态报告",
                device_serial="fake-1",
                status="failed",
                started_at=_iso(BOX),
                ended_at=_iso(BOX + timedelta(seconds=6)),
                total_steps=3,
                summary={
                    "duration_ms": 6000,
                    "passed_steps": 1,
                    "failed_steps": 1,
                    "skipped_steps": 1,
                },
            )
        )
        step1 = StepResult(
            run_id=run_id,
            step_id="s1",
            step_name="打开应用",
            step_type="app",
            step_index=1,
            status="passed",
            duration_ms=2000,
            attempts=1,
            started_at=_iso(BOX),
            ended_at=_iso(BOX + timedelta(seconds=2)),
        )
        step2 = StepResult(
            run_id=run_id,
            step_id="s2",
            step_name="点击登录",
            step_type="click",
            step_index=2,
            status="failed",
            duration_ms=2000,
            attempts=1,
            started_at=_iso(BOX + timedelta(seconds=2)),
            ended_at=_iso(BOX + timedelta(seconds=4, milliseconds=500)),
            error={"code": "TARGET_NOT_FOUND", "message": "找不到登录按钮"},
        )
        step3 = StepResult(
            run_id=run_id,
            step_id="s3",
            step_name="输入账号",
            step_type="input",
            step_index=3,
            status="skipped",
            duration_ms=0,
            attempts=1,
            started_at=_iso(BOX + timedelta(seconds=4, milliseconds=500)),
            ended_at=_iso(BOX + timedelta(seconds=6)),
        )
        db.add_all([step1, step2, step3])
        db.flush()
        failed_id = int(step2.id)
        if records is None:
            records = _default_device_records(failed_id)
        elif callable(records):
            records = records(failed_id)
        _write_jsonl(path, records)
        meta: dict[str, Any] = {"samples": len(records), "serial": "fake-1", "started_by_run": True}
        if interval_s is not None:
            meta["interval_s"] = interval_s
        db.add(
            Artifact(
                run_id=run_id,
                step_result_id=None,
                kind="device_state",
                name=artifact_name,
                path=str(path),
                size=path.stat().st_size,
                created_at=_iso(BOX),
                meta=meta,
            )
        )
    return {
        "run_id": run_id,
        "device_state_path": path,
        "records": records,
        "failed_step_id": failed_id,
    }


def _seed_plain_run(tmp_path: Path, *, run_id: int = 41) -> dict[str, Any]:
    with session_scope() as db:
        db.add(
            Run(
                id=run_id,
                script_id="sc1",
                script_name="旧报告",
                device_serial="fake-1",
                status="succeeded",
                started_at=_iso(BOX),
                ended_at=_iso(BOX + timedelta(seconds=2)),
                total_steps=1,
                summary={"duration_ms": 2000, "passed_steps": 1},
            )
        )
        db.add(
            StepResult(
                run_id=run_id,
                step_id="s1",
                step_name="打开应用",
                step_type="app",
                step_index=1,
                status="passed",
                duration_ms=2000,
                attempts=1,
                started_at=_iso(BOX),
                ended_at=_iso(BOX + timedelta(seconds=2)),
            )
        )
    return {"run_id": run_id}


def _read_zip(result: dict[str, Any]) -> tuple[list[str], dict[str, str]]:
    with zipfile.ZipFile(result["path"]) as archive:
        names = archive.namelist()
        texts = {
            name: archive.read(name).decode("utf-8")
            for name in names
            if name.endswith((".html", ".xml", ".json", ".jsonl"))
        }
        return names, texts


# ================================================================ read_device_state
def test_read_device_state_parses_and_skips_bad_lines(tmp_path: Path) -> None:
    base = datetime(2026, 12, 23, 9, 0, 1, 123000, tzinfo=UTC)
    start = {
        "ts": _iso(base),
        "trigger": "start",
        "storage": {
            "total_kb": 244000000,
            "used_kb": 180000000,
            "free_kb": 65536000,
            "use_pct": 74,
        },
        "network": {"type": "wifi", "airplane": False, "mobile_data": True, "proxy": None},
        "battery": {"level": 86, "charging": True},
        "device": {"model": "Xiaomi 15", "android": "16", "sdk": 36},
    }
    degraded = {"ts": _iso(base + timedelta(seconds=10)), "trigger": "interval", "storage": None, "network": {"type": "unknown"}}
    step_fail = {
        "ts": _iso(base + timedelta(seconds=12)),
        "trigger": "step_fail",
        "step_id": "s2",
        "node_address": "1-2",
        "step_result_id": 42,
        "storage": {"free_kb": 65536000, "use_pct": 74},
        "network": {"type": "none", "airplane": True},
    }
    bare = {"ts": _iso(base + timedelta(seconds=15)), "trigger": "interval"}
    path = _write_jsonl(
        tmp_path / "device_state.jsonl",
        [
            start,
            "not json at all",
            "[]",
            json.dumps({"trigger": "interval"}),
            json.dumps({"ts": "not-a-time", "trigger": "interval"}),
            json.dumps({"ts": None}),
            degraded,
            "",
            step_fail,
            bare,
        ],
    )

    entries = read_device_state(path)

    assert len(entries) == 4
    first = entries[0]
    assert first["kind"] == "device_state"
    assert first["trigger"] == "start"
    assert first["ts"] == "2026-12-23T09:00:01.123+00:00"
    assert first["at"] == base.timestamp()
    assert first["storage"]["free_kb"] == 65536000
    assert first["network"]["type"] == "wifi"
    assert first["battery"] == {"level": 86, "charging": True}
    assert first["device"] == {"model": "Xiaomi 15", "android": "16", "sdk": 36}
    assert first["text"] == "存储剩余 62.5 GB (74%) · Wi‑Fi"
    assert first["raw"] == start
    for key in ("step_id", "node_address", "step_result_id"):
        assert key not in first

    second = entries[1]
    assert second["storage"] is None
    assert second["network"] == {"type": "unknown"}
    assert second["text"] == "网络未知"

    third = entries[2]
    assert third["step_id"] == "s2"
    assert third["node_address"] == "1-2"
    assert third["step_result_id"] == 42
    assert third["text"] == "存储剩余 62.5 GB (74%) · 无网络 · 飞行模式"

    fourth = entries[3]
    assert fourth["storage"] is None
    assert fourth["network"] is None
    assert fourth["battery"] is None
    assert "device" not in fourth
    assert fourth["text"] == "设备状态"


def test_read_device_state_sorts_handles_unknown_fields_and_missing_file(tmp_path: Path) -> None:
    assert read_device_state(tmp_path / "missing.jsonl") == []
    path = _write_jsonl(
        tmp_path / "state.jsonl",
        [
            {"ts": _iso(BOX + timedelta(seconds=2)), "trigger": "end", "extra": {"ignored": True}},
            {"ts": _iso(BOX), "trigger": "start", "storage": "broken", "network": [1, 2]},
            {
                "ts": _iso(BOX + timedelta(seconds=1)),
                "trigger": "interval",
                "storage": {"free_kb": None},
                "battery": {"level": "bad"},
                "device": {},
            },
        ],
    )

    entries = read_device_state(path)

    assert [item["trigger"] for item in entries] == ["start", "interval", "end"]
    assert entries[0]["storage"] is None and entries[0]["network"] is None
    assert entries[0]["text"] == "设备状态"
    assert entries[1]["storage"] == {"free_kb": None}
    assert entries[1]["text"] == "设备状态"
    assert "device" not in entries[1]
    assert "read_device_state" in timeline.__all__


# ================================================================ 时间线归类
def _step_ns(row_id: int, step_id: str, start: datetime, end: datetime) -> SimpleNamespace:
    return SimpleNamespace(
        id=row_id,
        step_id=step_id,
        step_name=step_id,
        step_index=row_id,
        started_at=_iso(start),
        ended_at=_iso(end),
    )


def test_build_timeline_assigns_device_state_and_counts(tmp_path: Path) -> None:
    steps = [
        _step_ns(1, "s1", BOX, BOX + timedelta(seconds=2)),
        _step_ns(2, "s2", BOX + timedelta(seconds=2), BOX + timedelta(seconds=4)),
        _step_ns(3, "s3", BOX + timedelta(seconds=5), BOX + timedelta(seconds=6)),
    ]
    state_path = _write_jsonl(
        tmp_path / "state.jsonl",
        [
            _state_record(BOX + timedelta(seconds=0.5), "start", storage=_storage(100, 900), network=_net("wifi")),
            _state_record(BOX + timedelta(seconds=1.0), "interval", storage=_storage(100, 900), network=_net("wifi")),
            _state_record(BOX + timedelta(seconds=1.5), "interval", storage=_storage(100, 900), network=_net("wifi")),
            "bad line",
            _state_record(BOX + timedelta(seconds=3.0), "interval", storage=_storage(200, 800), network=_net("mobile")),
            # 失败快照晚于节点 ended_at（BOX+4s），但有显式 step_result_id → 仍归 s2。
            _state_record(
                BOX + timedelta(seconds=4.8),
                "step_fail",
                step_id="s2",
                node_address="2",
                step_result_id=2,
                storage=_storage(250, 750),
                network=_net("mobile"),
            ),
            _state_record(BOX + timedelta(seconds=9.0), "end", storage=_storage(300, 700), network=_net("wifi")),
            {"ts": "bad", "trigger": "interval"},
        ],
    )
    network_path = _write_jsonl(
        tmp_path / "network.jsonl",
        [
            {
                "ts": _iso(BOX + timedelta(seconds=3.5)),
                "host": "late.example.com",
                "port": 443,
                "scheme": "https",
                "step_result_id": 2,  # 非 device_state 仍按时间窗；3.5s 在 s2 窗口内
            },
            {
                "ts": _iso(BOX + timedelta(seconds=9.5)),
                "host": "outside.example.com",
                "port": 443,
                "scheme": "https",
                "step_result_id": 1,  # 其它类型不按 step_result_id 显式归类
            },
        ],
    )

    result = build_timeline(
        steps,
        [],
        [network_path],
        _iso(BOX),
        _iso(BOX + timedelta(seconds=10)),
        [],
        device_state_paths=[state_path],
    )

    assert {
        key: [item["trigger"] for item in result["steps"][key]["device_state"]]
        for key in result["steps"]
    } == {1: ["start", "interval", "interval"], 2: ["interval", "step_fail"], 3: []}
    assert all("device_state" in result["steps"][i] for i in (1, 2, 3))
    failed = result["steps"][2]["device_state"][-1]
    assert failed["trigger"] == "step_fail"
    assert failed["step_result_id"] == 2
    assert failed["node_address"] == "2"
    assert failed["step_id"] == "s2"
    assert failed["step_name"] == "s2"
    assert result["steps"][2]["device_state"][0]["step_id"] == "s2"
    assert result["steps"][2]["network"][0]["host"] == "late.example.com"
    assert [item["host"] for item in result["steps"][1]["network"]] == []

    assert result["counts"]["device_state"] == 6
    assert result["counts"]["network"] == 2
    assert result["counts"]["assigned"] == 6
    assert result["counts"]["unassigned"] == 2
    assert len(result["unassigned"]) == 2
    unassigned = {item["kind"]: item for item in result["unassigned"]}
    assert unassigned["device_state"]["trigger"] == "end"
    assert unassigned["network"]["host"] == "outside.example.com"

    kinds = [item["kind"] for item in result["timeline"]]
    assert kinds.count("device_state") == 6
    state_entries = [item for item in result["timeline"] if item["kind"] == "device_state"]
    assert [item["trigger"] for item in state_entries][:2] == ["start", "interval"]
    assert state_entries[-1]["trigger"] == "end"


def test_build_timeline_without_device_state_is_backward_compatible(tmp_path: Path) -> None:
    steps = [_step_ns(1, "s1", BOX, BOX + timedelta(seconds=2))]
    log_path = tmp_path / "run.log"
    local = BOX.astimezone()
    log_path.write_text(f"{local.strftime('%m-%d %H:%M:%S')}.000  1  2 I App: hello\n", encoding="utf-8")

    positional = build_timeline(steps, [log_path], [], _iso(BOX), _iso(BOX + timedelta(seconds=2)))
    keyword = build_timeline(
        steps, [log_path], [], _iso(BOX), _iso(BOX + timedelta(seconds=2)), None, device_state_paths=None
    )

    for result in (positional, keyword):
        assert result["steps"][1]["device_state"] == []
        assert result["counts"]["device_state"] == 0
        assert result["steps"][1]["logcat"][0]["text"] == "hello"
        assert all(item["kind"] != "device_state" for item in result["timeline"])


# ================================================================ 环境摘要
def _default_env_entries(tmp_path: Path) -> list[dict[str, Any]]:
    records = [
        _state_record(
            BOX,
            "start",
            storage=_storage(180000000, 65536000),
            network=_net("wifi"),
            battery={"level": 86, "charging": True},
            device={"model": "Xiaomi 15", "android": "16", "sdk": 36},
        ),
        _state_record(
            BOX + timedelta(seconds=10),
            "interval",
            storage=_storage(180001024, 65534976),
            network=_net("wifi"),
        ),
        _state_record(
            BOX + timedelta(seconds=20),
            "interval",
            storage=_storage(180100000, 65436000),
            network=_net("mobile"),
        ),
        _state_record(
            BOX + timedelta(seconds=30),
            "interval",
            storage=_storage(180200000, 65345600),
            network=_net("unknown"),
        ),
        _state_record(
            BOX + timedelta(seconds=40),
            "interval",
            storage=_storage(181000000, 64536000),
            network=_net("none", airplane=True),
        ),
        _state_record(BOX + timedelta(seconds=50), "interval", storage=None, network=None),
        _state_record(
            BOX + timedelta(seconds=60),
            "end",
            storage=_storage(182000000, 63536000),
            network=_net("wifi", airplane=False),
        ),
    ]
    return _read_entries(tmp_path, records)


def test_environment_summary_numeric_values_and_network_policy(tmp_path: Path) -> None:
    entries = _default_env_entries(tmp_path)
    run = SimpleNamespace(
        started_at=_iso(BOX),
        ended_at=_iso(BOX + timedelta(seconds=60)),
    )
    artifacts = [SimpleNamespace(kind="device_state", meta={"interval_s": 5, "samples": 7})]

    env = _environment_summary(entries, run, artifacts)

    assert env is not None
    assert env["samples"] == 7
    assert env["interval_s"] == 5
    assert env["started_at"] == _iso(BOX)
    assert env["ended_at"] == _iso(BOX + timedelta(seconds=60))
    assert env["device"] == {"model": "Xiaomi 15", "android": "16", "sdk": 36}

    storage = env["storage"]
    assert storage["start_used_kb"] == 180000000
    assert storage["start_free_kb"] == 65536000
    assert storage["end_used_kb"] == 182000000
    assert storage["end_free_kb"] == 63536000
    assert storage["total_kb"] == 244000000
    assert storage["delta_used_kb"] == 182000000 - 180000000
    assert storage["min_free_kb"] == 63536000
    assert storage["min_free_at"] == _iso(BOX + timedelta(seconds=60))
    assert storage["min_free_at"] == "2026-12-23T09:01:00.000+00:00"
    # storage.samples 只统计有可用存储数值的样本；t=50s 的 storage=null 不计入。
    assert storage["samples"] == 6

    network = env["network"]
    assert network["start_type"] == "wifi"
    assert network["end_type"] == "wifi"
    assert network["transitions"] == [
        {"ts": _iso(BOX + timedelta(seconds=20)), "from": "wifi", "to": "mobile"},
        {"ts": _iso(BOX + timedelta(seconds=40)), "from": "mobile", "to": "none"},
        {"ts": _iso(BOX + timedelta(seconds=60)), "from": "none", "to": "wifi"},
    ]
    assert network["airplane_ever"] is True
    assert network["disconnected_samples"] == 1


def test_environment_summary_interval_device_fallback_and_empty_cases(tmp_path: Path) -> None:
    entries = _default_env_entries(tmp_path)
    run = SimpleNamespace(started_at=_iso(BOX), ended_at=_iso(BOX + timedelta(seconds=60)))

    assert _environment_summary([], run, []) is None
    assert _environment_summary(None, run, []) is None

    # 没有 artifact / meta 缺 interval_s → 默认 10；meta 显式 0 保留 0。
    assert _environment_summary(entries, run, [])["interval_s"] == 10
    assert _environment_summary(
        entries, run, [SimpleNamespace(kind="device_state", meta={})]
    )["interval_s"] == 10
    assert _environment_summary(
        entries,
        run,
        [
            SimpleNamespace(kind="logcat", meta={"interval_s": 99}),
            SimpleNamespace(kind="device_state", meta={"interval_s": 0}),
        ],
    )["interval_s"] == 0

    # device：start 条目没有 device 时取后续首个带 device 的样本。
    fallback_entries = _read_entries(
        tmp_path,
        [
            _state_record(BOX, "start", storage=_storage(100, 900), network=_net("wifi")),
            _state_record(
                BOX + timedelta(seconds=1),
                "interval",
                network=_net("wifi"),
                device={"model": "Pixel 9", "android": "15"},
            ),
        ],
    )
    env = _environment_summary(fallback_entries, run, [])
    assert env is not None
    assert env["device"] == {"model": "Pixel 9", "android": "15", "sdk": None}
    assert env["storage"]["samples"] == 1
    # 只有一个存储样本时起止同一份，变化量为 0。
    assert env["storage"]["delta_used_kb"] == 0
    assert env["storage"]["min_free_kb"] == 900

    # 只有网络、没有任何存储/设备信息：摘要仍存在，存储字段全部降级为 None。
    network_only = _read_entries(
        tmp_path,
        [
            _state_record(
                BOX,
                "start",
                storage=None,
                network=_net("unknown"),
            ),
            _state_record(
                BOX + timedelta(seconds=1),
                "interval",
                storage={"free_kb": None},
                network={"type": ""},
            ),
        ],
    )
    env = _environment_summary(network_only, run, [])
    assert env is not None
    assert env["device"] is None
    assert env["samples"] == 2
    assert env["storage"] == {
        "start_used_kb": None,
        "start_free_kb": None,
        "end_used_kb": None,
        "end_free_kb": None,
        "total_kb": None,
        "delta_used_kb": None,
        "min_free_kb": None,
        "min_free_at": None,
        "samples": 0,
    }
    assert env["network"] == {
        "start_type": None,
        "end_type": None,
        "transitions": [],
        "airplane_ever": False,
        "disconnected_samples": 0,
    }


def test_environment_summary_device_falls_back_to_artifact_meta(tmp_path: Path) -> None:
    entries = _read_entries(
        tmp_path,
        [
            _state_record(
                BOX,
                "start",
                storage=_storage(100, 900),
                network=_net("wifi"),
            )
        ],
    )
    run = SimpleNamespace(started_at=_iso(BOX), ended_at=_iso(BOX + timedelta(seconds=5)))
    artifacts = [
        SimpleNamespace(
            kind="device_state",
            meta={"interval_s": 10, "device": {"model": "Redmi Note", "android": "14", "sdk": 34}},
        )
    ]
    env = _environment_summary(entries, run, artifacts)
    assert env is not None
    assert env["device"] == {"model": "Redmi Note", "android": "14", "sdk": 34}


def test_environment_summary_app_performance_and_battery(tmp_path: Path) -> None:
    app = {
        "package": "com.example.shop",
        "pss_kb": 200000,
        "rss_kb": 150000,
        "fps": 58.0,
        "frames": 100,
        "janky_pct": 0.5,
    }
    entries = _read_entries(
        tmp_path,
        [
            _state_record(
                BOX,
                "start",
                storage=_storage(100, 900),
                network=_net("wifi"),
                battery={"level": 90, "charging": True},
                app=app,
            ),
            _state_record(
                BOX + timedelta(seconds=1),
                "interval",
                storage=None,
                network=_net("wifi"),
                battery={"level": 88, "charging": True},
                app={**app, "pss_kb": 240000, "rss_kb": 170000, "fps": 60.0, "frames": 160, "janky_pct": 1.25},
            ),
            _state_record(
                BOX + timedelta(seconds=2),
                "end",
                storage=_storage(110, 890),
                network=_net("wifi"),
                battery={"level": 85, "charging": False},
                app={**app, "pss_kb": 210000, "rss_kb": 160000, "fps": 0.0, "frames": 160, "janky_pct": 1.25},
            ),
        ],
    )
    run = SimpleNamespace(started_at=_iso(BOX), ended_at=_iso(BOX + timedelta(seconds=2)))
    env = _environment_summary(
        entries,
        run,
        [SimpleNamespace(kind="device_state", meta={"interval_s": 10})],
    )
    assert env is not None
    assert env["app"] == {
        "package": "com.example.shop",
        "pss_kb": 210000,
        "pss_max_kb": 240000,
        "rss_kb": 160000,
        "fps": 0.0,
        "fps_avg": round((58.0 + 60.0 + 0.0) / 3, 1),
        "janky_pct": 1.25,
        "samples": 3,
    }
    assert env["battery"] == {
        "start_level": 90,
        "end_level": 85,
        "min_level": 85,
        "min_at": _iso(BOX + timedelta(seconds=2)),
        "charging_samples": 2,
        "charging": False,
        "samples": 3,
    }
    assert env["storage"]["samples"] == 2  # interval 不算存储，仅 start/end


def test_environment_summary_total_prefers_end_sample(tmp_path: Path) -> None:
    entries = _read_entries(
        tmp_path,
        [
            _state_record(
                BOX,
                "start",
                storage={"used_kb": 100, "free_kb": 900, "total_kb": 1000},
                network=_net("wifi"),
            ),
            _state_record(
                BOX + timedelta(seconds=1),
                "end",
                storage={"used_kb": 200, "free_kb": 800, "total_kb": 2000},
                network=_net("wifi"),
            ),
        ],
    )
    env = _environment_summary(entries, SimpleNamespace(started_at=None, ended_at=None), [])
    assert env is not None
    assert env["storage"]["total_kb"] == 2000
    assert env["storage"]["delta_used_kb"] == 100
    assert env["storage"]["min_free_kb"] == 800
    assert env["storage"]["min_free_at"] == _iso(BOX + timedelta(seconds=1))


# ================================================================ 应用内存曲线
def test_memory_curve_pss_rss_segments_and_fallbacks(tmp_path: Path) -> None:
    assert _memory_curve([]) is None
    assert _memory_curve([{"ts": _iso(BOX), "trigger": "interval", "app": {"package": "com.demo"}}]) is None

    entries = _read_entries(
        tmp_path,
        [
            _state_record(BOX, "start", app={"package": "com.demo", "pss_kb": 204800, "rss_kb": 102400}),
            _state_record(BOX + timedelta(seconds=10), "interval", app={"package": "com.demo", "pss_kb": 204800, "rss_kb": 102400}),
            _state_record(BOX + timedelta(seconds=20), "interval", app={"package": "com.demo", "pss_kb": 409600, "rss_kb": 204800}),
            _state_record(BOX + timedelta(seconds=30), "interval", app={"package": "com.demo"}),
            _state_record(BOX + timedelta(seconds=40), "end", app={"package": "com.demo", "pss_kb": 409600, "rss_kb": 204800}),
        ],
    )
    curve = _memory_curve(entries)
    assert curve is not None
    assert [len(seg) for seg in curve["pss"]] == [3, 1]
    assert [len(seg) for seg in curve["rss"]] == [3, 1]
    assert curve["y_max"] >= 409600
    # 内存越大 y 越小；同一段内 x 单调递增。
    pss = curve["pss"][0]
    assert pss[0]["y"] > pss[2]["y"]
    assert [point["x"] for point in pss] == sorted(point["x"] for point in pss)
    assert all(8.0 <= point["x"] <= 412.0 for point in pss)
    assert all(12.0 <= point["y"] <= 76.0 for point in pss)


# ================================================================ 节点内设备状态
def test_step_device_states_adjacent_dedupe_keeps_changes_and_last(tmp_path: Path) -> None:
    entries = _read_entries(
        tmp_path,
        [
            _state_record(BOX, "interval", storage=_storage(100, 900, pct=10), network=_net("wifi"), battery={"level": 80}),
            _state_record(BOX + timedelta(seconds=1), "interval", storage=_storage(100, 900, pct=10), network=_net("wifi"), battery={"level": 80}),
            _state_record(BOX + timedelta(seconds=2), "interval", storage=_storage(100, 900, pct=10), network=_net("mobile"), battery={"level": 80}),
            _state_record(BOX + timedelta(seconds=3), "interval", storage=_storage(100, 900, pct=10), network=_net("mobile"), battery={"level": 80}),
            _state_record(BOX + timedelta(seconds=4), "interval", storage=_storage(150, 850, pct=15), network=_net("mobile"), battery={"level": 80}),
            _state_record(BOX + timedelta(seconds=5), "interval", storage=_storage(150, 850, pct=15), network=_net("mobile"), battery={"level": 80}),
            _state_record(BOX + timedelta(seconds=6), "interval", storage=_storage(150, 850, pct=15), network=_net("mobile"), battery={"level": 80}),
        ],
    )

    views = _step_device_states(entries, failed=False)

    assert [item["ts_short"] for item in views] == [
        _local_clock(BOX + timedelta(seconds=offset)) for offset in (0, 2, 4, 6)
    ]
    assert [item["trigger"] for item in views] == ["interval"] * 4
    assert [item["trigger_label"] for item in views] == ["定时"] * 4
    assert all(item["is_failure"] is False for item in views)
    assert views[0]["network_label"] == "Wi‑Fi"
    assert views[0]["free_kb"] == 900
    assert views[0]["free_text"] == "900 KB (10%)"
    assert views[0]["storage_text"] == "剩余 900 KB (10%)"
    assert views[0]["text"] == "存储剩余 900 KB (10%) · Wi‑Fi"
    assert views[2]["network_label"] == "移动网络"
    assert views[2]["free_text"] == "850 KB (15%)"
    assert views[0]["storage"] == _storage(100, 900, pct=10)

    # 电量变化也属于指纹变化。
    battery_change = _read_entries(
        tmp_path,
        [
            _state_record(BOX, "interval", storage=_storage(100, 900), network=_net("wifi"), battery={"level": 80}),
            _state_record(BOX + timedelta(seconds=1), "interval", storage=_storage(100, 900), network=_net("wifi"), battery={"level": 79}),
        ],
    )
    assert len(_step_device_states(battery_change, failed=False)) == 2


def test_step_device_states_keeps_failure_snapshot_and_falls_back_to_last(tmp_path: Path) -> None:
    same = {"storage": _storage(100, 900), "network": _net("wifi"), "battery": {"level": 80}}
    with_fail = _read_entries(
        tmp_path,
        [
            _state_record(BOX, "interval", **same),
            _state_record(BOX + timedelta(seconds=1), "interval", **same),
            _state_record(BOX + timedelta(seconds=2), "step_fail", **same),
            _state_record(BOX + timedelta(seconds=3), "interval", **same),
        ],
    )

    failed_views = _step_device_states(with_fail, failed=True)
    assert [item["ts_short"] for item in failed_views] == [
        _local_clock(BOX + timedelta(seconds=offset)) for offset in (0, 2, 3)
    ]
    assert [item["is_failure"] for item in failed_views] == [False, True, False]
    assert failed_views[1]["trigger"] == "step_fail"
    assert failed_views[1]["trigger_label"] == "失败时刻"
    assert failed_views[1]["network_label"] == "Wi‑Fi"
    assert failed_views[2]["trigger"] == "interval"
    assert failed_views[2]["trigger_label"] == "定时"

    # 非失败节点：step_fail 仍标记，但不额外强制最后一条为失败。
    passed_views = _step_device_states(with_fail, failed=False)
    assert [item["is_failure"] for item in passed_views] == [False, True, False]

    # 失败节点窗口里没有 trigger=step_fail：失败快照回退到最后一条并标 is_failure。
    no_fail_trigger = _read_entries(
        tmp_path,
        [
            _state_record(BOX, "interval", **same),
            _state_record(BOX + timedelta(seconds=1), "interval", **same),
            _state_record(BOX + timedelta(seconds=2), "interval", **same),
        ],
    )
    fallback_views = _step_device_states(no_fail_trigger, failed=True)
    assert len(fallback_views) == 2
    assert [item["is_failure"] for item in fallback_views] == [False, True]
    assert fallback_views[-1]["trigger"] == "interval"
    assert fallback_views[-1]["trigger_label"] == "失败时刻"
    assert [item["is_failure"] for item in _step_device_states(no_fail_trigger, failed=False)] == [False, False]


def test_step_device_states_caps_at_50_keeping_failure_and_tail(tmp_path: Path) -> None:
    changing = _read_entries(
        tmp_path,
        [
            _state_record(
                BOX + timedelta(seconds=index),
                "interval",
                storage=_storage(1000 + index, 100000 - index),
                network=_net("wifi"),
                battery={"level": 80},
            )
            for index in range(120)
        ],
    )
    views = _step_device_states(changing, failed=False)
    assert len(views) == 50
    assert views[0]["ts_short"] == _local_clock(BOX + timedelta(seconds=70))
    assert views[-1]["ts_short"] == _local_clock(BOX + timedelta(seconds=119))
    assert views[0]["is_failure"] is False and views[-1]["is_failure"] is False
    assert [item["ts_short"] for item in views] == sorted(item["ts_short"] for item in views)

    with_failure = _read_entries(
        tmp_path,
        [
            _state_record(
                BOX + timedelta(seconds=index),
                "step_fail" if index == 60 else "interval",
                storage=_storage(1000 + index, 100000 - index),
                network=_net("wifi"),
                battery={"level": 80},
            )
            for index in range(120)
        ],
    )
    failed_views = _step_device_states(with_failure, failed=True)
    assert len(failed_views) == 50
    failures = [item for item in failed_views if item["is_failure"]]
    assert len(failures) == 1
    assert failures[0]["trigger"] == "step_fail"
    assert failures[0]["trigger_label"] == "失败时刻"
    assert failures[0]["ts_short"] == _local_clock(BOX + timedelta(seconds=60))
    assert failed_views[0]["ts_short"] == _local_clock(BOX + timedelta(seconds=60))
    assert failed_views[1]["ts_short"] == _local_clock(BOX + timedelta(seconds=71))
    assert failed_views[-1]["ts_short"] == _local_clock(BOX + timedelta(seconds=119))

    # 失败节点没有 step_fail 样本：末尾一条被保留并标记为失败时刻。
    no_trigger = _step_device_states(changing, failed=True)
    assert len(no_trigger) == 50
    assert no_trigger[-1]["is_failure"] is True
    assert no_trigger[-1]["trigger_label"] == "失败时刻"
    assert no_trigger[0]["is_failure"] is False


# ================================================================ 事件 / 节点外记录 / 预览
def test_event_labels_and_views_for_capture_summary_and_report_failed() -> None:
    assert _EVENT_LABELS["capture_summary"] == "采集概览"
    assert _EVENT_LABELS["report_failed"] == "报告生成失败"

    summary = _node_event_view(
        {
            "event_type": "capture_summary",
            "raw": {
                "run_id": 1,
                "serial": "fake-1",
                "channels": {
                    "logcat": {"started": True, "lines": 320},
                    "network": {"started": True, "domain_count": 12, "record_count": 40},
                    "device_state": {"started": True, "samples": 31},
                },
                "errors": [],
            },
            "ts": _iso(BOX),
        }
    )
    assert summary["label"] == "采集概览"
    assert "日志 320 行" in summary["text"]
    assert "域名 12 个 / 40 条" in summary["text"]
    assert "状态 31 条" in summary["text"]

    disabled = _node_event_view(
        {
            "event_type": "capture_summary",
            "raw": {
                "channels": {
                    "logcat": {"started": False},
                    "network": {"started": False},
                    "device_state": {"started": False},
                },
                "errors": [{"source": "network", "message": "x"}],
            },
            "ts": _iso(BOX),
        }
    )
    assert "日志 未启用" in disabled["text"]
    assert "域名 未启用" in disabled["text"]
    assert "状态 未启用" in disabled["text"]
    assert "错误 1 个" in disabled["text"]

    failed = _node_event_view(
        {
            "event_type": "report_failed",
            "raw": {"code": "INTERNAL", "message": "报告写入失败"},
            "ts": _iso(BOX),
        }
    )
    assert failed["label"] == "报告生成失败"
    assert "INTERNAL" in failed["text"]
    assert "报告写入失败" in failed["text"]


def test_unassigned_view_formats_device_state_readably(tmp_path: Path) -> None:
    entries = _read_entries(
        tmp_path,
        [
            _state_record(
                BOX,
                "step_fail",
                step_result_id=9,
                storage=_storage(180000000, 65536000),
                network=_net("wifi"),
            )
        ],
    )
    assert _KIND_LABELS["device_state"] == "设备状态"
    view = _unassigned_view(entries[0])
    assert view["kind_label"] == "设备状态"
    assert view["ts"] == _local_clock(BOX)
    assert view["text"] == "失败时刻 · 存储剩余 62.5 GB (74%) · Wi‑Fi"


def test_evidence_view_device_state_preview_tail_30(tmp_path: Path) -> None:
    records = [
        _state_record(
            BOX + timedelta(seconds=index),
            "step_fail" if index == 40 else "interval",
            storage=_storage(180000000 + index, 65536000 - index),
            network=_net("wifi" if index % 2 == 0 else "mobile"),
        )
        for index in range(45)
    ]
    path = _write_jsonl(tmp_path / "device_state_many.jsonl", records)
    artifact = SimpleNamespace(kind="device_state", name="device state fake-1", size=path.stat().st_size)

    view = _evidence_view(artifact, path, "device_state/device_state_many.jsonl")

    assert view["kind"] == "device_state"
    assert view["file"] == "device_state/device_state_many.jsonl"
    assert view["records"] == 45
    assert view["samples"] == 45
    assert len(view["preview"]) == 30
    assert view["preview"][0]["ts"] == _iso(BOX + timedelta(seconds=15))
    assert view["preview"][-1]["ts"] == _iso(BOX + timedelta(seconds=44))
    assert view["preview"][0]["ts_short"] == _local_clock(BOX + timedelta(seconds=15))
    assert view["preview"][0]["text"].startswith("存储剩余 ")
    assert [item["ts"][:19] for item in view["preview"]] == [
        _iso(BOX + timedelta(seconds=index))[:19] for index in range(15, 45)
    ]
    failure = next(item for item in view["preview"] if item["ts"] == _iso(BOX + timedelta(seconds=40)))
    assert failure["is_failure"] is True
    assert failure["trigger"] == "step_fail"
    assert failure["trigger_label"] == "失败时刻"
    assert all("ts_short" in item and "free_text" in item for item in view["preview"])


# ================================================================ build_report 集成
def test_report_cards_match_app_summary() -> None:
    summary = {
        "total_steps": 3,
        "passed_steps": 1,
        "failed_steps": 1,
        "error_steps": 0,
        "skipped_steps": 1,
        "duration_ms": 6000,
    }
    metrics_points = [
        {"ts": "2026-12-23T09:00:00.000+00:00", "metric": "app_fps", "value": 50.0},
        {"ts": "2026-12-23T09:00:05.000+00:00", "metric": "app_fps", "value": 60.0},
        {"ts": "2026-12-23T09:00:10.000+00:00", "metric": "app_fps", "value": None},
        {"ts": "2026-12-23T09:00:00.000+00:00", "metric": "mirror_fps", "value": 40.0},
        {"ts": "2026-12-23T09:00:05.000+00:00", "metric": "mirror_fps", "value": 20.0},
    ]
    entries = [
        {"ts": _iso(BOX), "app": {"pss_kb": 2048}},
        {"ts": _iso(BOX + timedelta(seconds=1)), "app": {"pss_kb": 4096}},
        {"ts": _iso(BOX + timedelta(seconds=2)), "app": {"pss_kb": 3072}},
    ]
    environment = {"battery": {"start_level": 86, "end_level": 79}}
    cards = _report_cards(None, summary, metrics_points, entries, environment)
    by_key = {card["key"]: card for card in cards}
    assert by_key["duration"] == {
        "key": "duration",
        "label": "运行时长",
        "swatch": "",
        "value": "6.0 s",
        "hint": "共 3 个节点",
    }
    assert by_key["steps"]["value"] == "1 通过 / 1 失败"
    assert by_key["steps"]["hint"] == "通过率 33% · 跳过 1"
    assert by_key["fps"]["swatch"] == "app"
    assert by_key["fps"]["value"] == "平均 55.0"
    assert by_key["fps"]["hint"] == "最低 50.0 · 镜像 均 30.0 / 最低 20.0"
    assert by_key["memory"]["label"] == "运存占用 (PSS)"
    assert by_key["memory"]["value"] == "平均 3.0 MB"
    assert by_key["memory"]["hint"] == "最大 4.0 MB · 3 个采样点"
    assert by_key["battery"]["value"] == "86% → 79%"
    assert by_key["battery"]["hint"] == "变化 -7%"

    # 无 metrics 时回退 device_state.app.fps；无数据卡片给出占位。
    legacy = _report_cards(
        None,
        {"total_steps": 0, "duration_ms": 0},
        [],
        [
            {"ts": _iso(BOX), "app": {"fps": 30.0}},
            {"ts": _iso(BOX + timedelta(seconds=1)), "app": {"fps": 22.0}},
        ],
        None,
    )
    legacy_by_key = {card["key"]: card for card in legacy}
    assert legacy_by_key["fps"]["value"] == "平均 26.0"
    assert legacy_by_key["fps"]["hint"] == "最低 22.0"
    assert legacy_by_key["memory"]["value"] == "—"
    assert legacy_by_key["memory"]["hint"] == "本次运行无内存采样"
    assert legacy_by_key["battery"]["value"] == "—"
    assert legacy_by_key["duration"]["hint"] == "无节点数据"


def test_report_chart_combines_fps_and_memory_with_step_lanes() -> None:
    run = SimpleNamespace(started_at=_iso(BOX), ended_at=_iso(BOX + timedelta(seconds=4)))
    steps = [
        SimpleNamespace(
            id=1,
            step_id="s1",
            step_name="打开应用",
            step_index=0,
            started_at=_iso(BOX),
            ended_at=_iso(BOX + timedelta(seconds=2)),
            status="passed",
            duration_ms=2000,
            output={"timing": {"before_wait_ms": 100, "exec_ms": 1800, "after_wait_ms": 100}},
        ),
        SimpleNamespace(
            id=2,
            step_id="s2",
            step_name="点击登录",
            step_index=1,
            started_at=_iso(BOX + timedelta(seconds=2)),
            ended_at=_iso(BOX + timedelta(seconds=4)),
            status="failed",
            duration_ms=2000,
            output=None,
        ),
    ]
    base = BOX.timestamp()
    metrics_points = [
        {"ts": _iso(BOX), "at": base, "metric": "app_fps", "value": 60.0, "unit": "fps", "source": "surfaceflinger", "dims": {}},
        {"ts": _iso(BOX + timedelta(seconds=1)), "at": base + 1, "metric": "app_fps", "value": 62.0, "unit": "fps", "source": "surfaceflinger", "dims": {}},
        {"ts": _iso(BOX + timedelta(seconds=3)), "at": base + 3, "metric": "app_fps", "value": 58.0, "unit": "fps", "source": "surfaceflinger", "dims": {}},
    ]
    entries = [
        {"ts": _iso(BOX), "app": {"pss_kb": 102400}},
        {"ts": _iso(BOX + timedelta(seconds=2)), "app": {"pss_kb": 153600}},
    ]
    chart = _report_chart(run, steps, metrics_points, entries)
    assert chart is not None
    assert chart["app"]["has_data"] is True
    assert chart["app"]["y_max"] == 70
    assert chart["memory"]["has_data"] is True
    assert chart["memory"]["y_max_mb"] >= 150
    app_points = [point for seg in chart["app"]["segments"] for point in seg]
    mem_points = [point for seg in chart["memory"]["segments"] for point in seg]
    assert len(app_points) == 3 and len(mem_points) == 2
    for point in (*app_points, *mem_points):
        assert 56.0 <= point["x"] <= 944.0
        assert 18.0 <= point["y"] <= 216.0
    assert [band["failed"] for band in chart["bands"]] == [False, True]
    assert [lane["tone"] for lane in chart["lanes"]] == ["pass", "fail"]
    assert chart["bands"][0]["x"] < chart["bands"][1]["x"]
    # 两个数据源都没有时不出图。
    assert _report_chart(run, steps, [], []) is None


def test_build_report_renders_app_style_header_cards_and_chart(report_env, tmp_path: Path) -> None:
    seed = _seed_state_report(tmp_path, run_id=47)
    metrics_path = tmp_path / "metrics.jsonl"
    _write_jsonl(
        metrics_path,
        [
            {"ts": _iso(BOX), "metric": "app_fps", "value": 55.0, "unit": "fps", "source": "surfaceflinger", "dims": {"package": "com.demo"}},
            {"ts": _iso(BOX + timedelta(seconds=5)), "metric": "app_fps", "value": 61.0, "unit": "fps", "source": "surfaceflinger", "dims": {"package": "com.demo"}},
            {"ts": _iso(BOX), "metric": "mirror_fps", "value": 45.0, "unit": "fps", "source": "mirror", "dims": {}},
            {"ts": _iso(BOX + timedelta(seconds=5)), "metric": "mirror_fps", "value": 50.0, "unit": "fps", "source": "mirror", "dims": {}},
            {"ts": _iso(BOX + timedelta(seconds=5)), "metric": "app_janky_pct", "value": 1.5, "unit": "%", "source": "surfaceflinger", "dims": {}},
        ],
    )
    with session_scope() as db:
        db.add(
            Artifact(
                run_id=seed["run_id"],
                step_result_id=None,
                kind="metrics",
                name="metrics fake-1",
                path=str(metrics_path),
                size=metrics_path.stat().st_size,
                created_at=_iso(BOX),
                meta={"app_fps_interval_s": 5, "mirror_fps_interval_s": 1, "samples": 5},
            )
        )
    result = build_report(seed["run_id"])
    html = _read_zip(result)[1]["index.html"]
    assert "运行 #47 · 运行报告" in html
    assert 'class="tl-summary"' in html and html.count('class="tl-kpi"') == 5
    assert "平均 58.0" in html and "最低 55.0 · 镜像 均 47.5 / 最低 45.0" in html
    assert "运存占用 (PSS)" in html
    assert "应用渲染帧率</span>" in html
    assert 'stroke="#6a56e0"' in html
    assert "tl-tag active" in html
    # 仍不依赖任何外部资源或脚本。
    lowered = html.lower()
    for needle in ("http://", "https://", "<script", "<link", "@import", "url("):
        assert needle not in lowered, needle


def test_build_report_renders_environment_html_svg_steps_json_and_junit(report_env, tmp_path: Path) -> None:
    seed = _seed_state_report(tmp_path)
    result = build_report(seed["run_id"])

    names, texts = _read_zip(result)
    html = texts["index.html"]
    junit = texts["junit.xml"]
    payload = json.loads(texts["steps.json"])

    state_files = [name for name in names if name.startswith("device_state/")]
    assert len(state_files) == 1
    assert state_files[0].endswith(".jsonl")
    with zipfile.ZipFile(result["path"]) as archive:
        bundled = archive.read(state_files[0]).decode("utf-8")
    assert bundled == seed["device_state_path"].read_text(encoding="utf-8")
    assert len(bundled.splitlines()) == 7
    assert not any(name.startswith("evidence/") for name in names)

    # ---- HTML：运行环境
    assert '<section class="env">' in html
    assert "运行环境" in html
    assert "Xiaomi 15" in html
    assert "Android 16" in html
    assert "SDK 36" in html
    assert "存储剩余" in html and "（基础信息）" in html
    assert "Wi‑Fi → Wi‑Fi" in html
    assert "切换 2 次" in html
    assert "7 次 · 间隔 10 秒" in html
    assert "设备状态为采样值，间隔 10 秒" in html
    assert "失败节点展示失败时刻快照" in html

    # 存储曲线已移除；无内存/帧率样本时不渲染内联 SVG 曲线。
    assert "存储剩余空间曲线" not in html
    assert "<polyline" not in html

    # 网络切换列表（2 次）。
    transitions = re.search(
        r'<ul class="env-transitions">(.*?)</ul>', html, flags=re.S
    )
    assert transitions is not None
    assert transitions.group(1).count("<li>") == 2
    assert "Wi‑Fi → 移动网络" in transitions.group(1)
    assert "移动网络 → Wi‑Fi" in transitions.group(1)
    assert "见 steps.json" not in transitions.group(1)

    # ---- HTML：节点内设备状态块（失败快照红色左边框）
    assert "设备状态（本节点内变化，共 4 条，显示 3 条）" in html
    assert "状态 4" in html and "状态 2" in html and "状态 1" in html
    assert 'class="fail-row"' in html
    assert "失败时刻" in html
    assert "62.4 GB (74%)" in html  # step_fail 快照行
    assert "62.3 GB (74%)" in html  # s3 的结束样本行
    assert "完整设备状态" in html
    assert state_files[0] in html  # 运行级「完整文件」列出 device_state/ 文件

    # 离线自包含：无外部 URL / 脚本 / 样式资源。
    lowered = html.lower()
    for needle in ("http://", "https://", "<script", "<link", "@import", "url("):
        assert needle not in lowered, needle

    # ---- steps.json 新信封
    assert set(payload) == {"environment", "steps", "metrics"}
    assert payload["metrics"] is None
    env = payload["environment"]
    assert env["samples"] == 7
    assert env["interval_s"] == 10
    assert env["device"] == {"model": "Xiaomi 15", "android": "16", "sdk": 36}
    assert env["storage"] == {
        "start_used_kb": 180000000,
        "start_free_kb": 65536000,
        "end_used_kb": 182000000,
        "end_free_kb": 65336000,
        "total_kb": 244000000,
        "delta_used_kb": 2000000,
        "min_free_kb": 65336000,
        "min_free_at": _iso(BOX + timedelta(seconds=5)),
        "samples": 7,
    }
    assert env["network"] == {
        "start_type": "wifi",
        "end_type": "wifi",
        "transitions": [
            {"ts": _iso(BOX + timedelta(seconds=2, milliseconds=500)), "from": "wifi", "to": "mobile"},
            {"ts": _iso(BOX + timedelta(seconds=5)), "from": "mobile", "to": "wifi"},
        ],
        "airplane_ever": False,
        "disconnected_samples": 0,
    }
    assert env["started_at"] == _iso(BOX)
    assert env["ended_at"] == _iso(BOX + timedelta(seconds=5))

    steps = payload["steps"]
    assert [item["step_id"] for item in steps] == ["s1", "s2", "s3"]
    for step in steps:
        assert set(step["timeline"]) == {"logcat", "network", "events", "device_state"}
        assert {"run_id", "status", "evidence", "screenshots", "duration_ms", "output"} <= set(step)
    # timeline.device_state 保留节点窗口内全量原始条目（不去重），step_fail 显式归入失败节点。
    s1_states = steps[0]["timeline"]["device_state"]
    s2_states = steps[1]["timeline"]["device_state"]
    s3_states = steps[2]["timeline"]["device_state"]
    assert [item["trigger"] for item in s1_states] == ["start", "interval"]
    assert [item["trigger"] for item in s2_states] == ["interval", "interval", "interval", "step_fail"]
    assert s2_states[-1]["step_result_id"] == seed["failed_step_id"]
    assert s2_states[-1]["ts"] == _iso(BOX + timedelta(seconds=4, milliseconds=700))
    assert [item["trigger"] for item in s3_states] == ["end"]
    assert steps[1]["evidence"] == []

    # ---- junit：失败节点 system-out 追加设备状态失败时刻摘要；其它节点不受影响。
    suite = ET.fromstring(junit)
    cases = list(suite.findall("testcase"))
    assert len(cases) == 3
    outs = {case.attrib["name"]: (case.findtext("system-out") or "") for case in cases}
    failed_out = next(text for name, text in outs.items() if "点击登录" in name)
    passed_out = next(text for name, text in outs.items() if "打开应用" in name)
    skipped_out = next(text for name, text in outs.items() if "输入账号" in name)
    assert "--- device state（失败时刻）---" in failed_out
    assert "失败时刻 · 存储剩余 62.4 GB (74%) · 移动网络" in failed_out
    assert "--- device state" not in passed_out
    assert "--- device state" not in skipped_out


def test_memory_curve_in_html(report_env, tmp_path: Path) -> None:
    records = _default_device_records(0)
    for index, record in enumerate(records):
        record["app"] = {"package": "com.demo", "pss_kb": 204800 + index * 1024, "rss_kb": 102400 + index * 512}
    seed = _seed_state_report(tmp_path, run_id=33, records=records)
    result = build_report(seed["run_id"])
    html = _read_zip(result)[1]["index.html"]
    assert "存储剩余空间曲线" not in html
    # 合并曲线卡：应用帧率 + 内存 PSS（默认开启的两条曲线）。
    assert "运行指标与节点" in html
    assert "内存 PSS" in html
    assert 'stroke="#a16207"' in html
    assert 'class="tl-chart"' in html
    assert "运存占用 (PSS)" in html
    assert "平均 203.0 MB" in html  # (204800 + 3*1024) / 1024
    assert "最大 206.0 MB · 7 个采样点" in html


def test_node_state_table_rendering(report_env, tmp_path: Path) -> None:
    seed = _seed_state_report(tmp_path, run_id=32)
    result = build_report(seed["run_id"])
    _names, texts = _read_zip(result)
    html = texts["index.html"]
    # 失败节点的 3 行（t2 / t4 / step_fail）+ 其余节点行：失败行带 fail-row，时间列用本地 HH:MM:SS。
    fail_row = re.search(r'<tr class="fail-row">(.*?)</tr>', html, flags=re.S)
    assert fail_row is not None
    assert _local_clock(BOX + timedelta(seconds=4, milliseconds=700)) in fail_row.group(1)
    assert "62.4 GB (74%)" in fail_row.group(1)
    assert "移动网络" in fail_row.group(1)
    assert "失败时刻" in fail_row.group(1)
    # s2 原始 4 条、去重展示 3 条；t3 与 t2 指纹相同，不重复展示。
    assert "共 4 条，显示 3 条" in html
    t3_clock = _local_clock(BOX + timedelta(seconds=3))
    assert t3_clock not in html
    # s3 只有设备状态也算可展开明细。
    assert "设备状态（本节点内变化，共 1 条" in html


def test_build_report_without_device_state_keeps_old_output_compatible(report_env, tmp_path: Path) -> None:
    seed = _seed_plain_run(tmp_path, run_id=42)
    result = build_report(seed["run_id"])
    names, texts = _read_zip(result)
    html = texts["index.html"]
    payload = json.loads(texts["steps.json"])
    junit = texts["junit.xml"]

    assert "index.html" in names and "junit.xml" in names and "steps.json" in names
    assert not any(name.startswith("device_state/") for name in names)
    assert set(payload) == {"environment", "steps", "metrics"}
    assert payload["metrics"] is None
    assert payload["environment"] is None
    assert [item["step_id"] for item in payload["steps"]] == ["s1"]
    assert payload["steps"][0]["timeline"]["device_state"] == []
    assert payload["steps"][0]["timeline"]["logcat"] == []
    assert payload["steps"][0]["status"] == "passed"

    assert '<section class="env">' not in html
    assert "<svg" not in html
    assert "<polyline" not in html
    assert "<h2>运行环境" not in html
    assert "设备状态（本节点内变化）" not in html
    assert "状态 " not in html
    assert "--- device state" not in junit
    assert "--- device state" not in html
    for needle in ("http://", "https://", "<script", "<link", "@import", "url("):
        assert needle not in html.lower(), needle


def test_build_report_renders_app_performance_battery_and_metric_columns(
    report_env, tmp_path: Path
) -> None:
    def records(failed_id: int) -> list[dict[str, Any]]:
        return [
            _state_record(
                BOX,
                "start",
                storage=_storage(180000000, 65536000),
                network=_net("wifi"),
                battery={"level": 90, "charging": True, "temperature_c": 33.5},
                app={
                    "package": "com.example.shop",
                    "pss_kb": 200000,
                    "rss_kb": 150000,
                    "fps": 58.0,
                    "frames": 100,
                    "janky_pct": 0.5,
                },
            ),
            _state_record(
                BOX + timedelta(seconds=1),
                "interval",
                storage=None,
                network=_net("wifi"),
                battery={"level": 88, "charging": True},
                app={
                    "package": "com.example.shop",
                    "pss_kb": 240000,
                    "rss_kb": 170000,
                    "fps": 60.0,
                    "frames": 160,
                    "janky_pct": 1.25,
                },
            ),
            _state_record(
                BOX + timedelta(seconds=5),
                "end",
                storage=_storage(182000000, 65336000),
                network=_net("wifi"),
                battery={"level": 85, "charging": False},
                app={
                    "package": "com.example.shop",
                    "pss_kb": 210000,
                    "rss_kb": 160000,
                    "fps": 0.0,
                    "frames": 160,
                    "janky_pct": 1.25,
                },
            ),
        ]

    seed = _seed_state_report(tmp_path, run_id=46, records=records)
    result = build_report(seed["run_id"])
    _names, texts = _read_zip(result)
    html = texts["index.html"]

    assert "应用性能（前台应用）" in html
    assert "com.example.shop · 205.1 MB" in html  # 最新 PSS 210000 KB
    assert "当前帧率 0.0 fps" in html
    assert "峰值 PSS 234.4 MB" in html  # 240000 KB
    assert "平均 39.3 fps" in html
    assert "卡顿 1.25%" in html
    assert "电池" in html
    assert "90% → 85%" in html
    assert "最低 85%" in html
    assert "最高温度" in html
    assert ">内存</th>" in html and ">帧率</th>" in html and ">电量</th>" in html
    assert "195.3 MB" in html and "58 fps" in html  # start 样本行
    assert "234.4 MB" in html and "60 fps" in html  # interval 样本行
    assert "88% · 充电中" in html  # 节点表格里的电量列


def test_build_report_device_state_without_storage_hides_curve_but_keeps_env(report_env, tmp_path: Path) -> None:
    records = [
        _state_record(BOX, "start", storage=None, network=_net("wifi"), device={"model": "Pixel 9", "android": "15", "sdk": 35}),
        _state_record(BOX + timedelta(seconds=1), "interval", storage=None, network=_net("mobile")),
        _state_record(BOX + timedelta(seconds=2), "interval", storage=None, network=_net("none", airplane=True)),
    ]
    seed = _seed_state_report(tmp_path, run_id=43, records=records, interval_s=0)
    result = build_report(seed["run_id"])
    _names, texts = _read_zip(result)
    html = texts["index.html"]
    payload = json.loads(texts["steps.json"])

    assert '<section class="env">' in html
    assert "Pixel 9" in html and "Android 15" in html and "SDK 35" in html
    assert "（基础信息）" not in html
    assert '<div class="env-main">—</div>' in html
    assert "存储剩余空间曲线" not in html
    assert "<svg" not in html
    assert "<polyline" not in html
    assert "Wi‑Fi → 无网络" in html
    assert "切换 2 次" in html
    assert "检测到飞行模式" in html
    assert "断网样本 1 条" in html
    assert "3 次 · 间隔 0 秒" in html

    env = payload["environment"]
    assert env["samples"] == 3
    assert env["interval_s"] == 0
    assert env["storage"]["samples"] == 0
    assert env["storage"]["min_free_kb"] is None
    assert env["network"]["start_type"] == "wifi"
    assert env["network"]["end_type"] == "none"


def test_build_report_network_transition_overflow_and_result_duration_columns(
    report_env, tmp_path: Path
) -> None:
    def alternating(_failed_id: int) -> list[dict[str, Any]]:
        return [
            _state_record(
                BOX + timedelta(seconds=2 * index),
                "start" if index == 0 else "interval",
                storage=_storage(180000000, 65536000 - index * 1000),
                network=_net("wifi" if index % 2 == 0 else "mobile"),
                device={"model": "Xiaomi 15", "android": "16", "sdk": 36},
            )
            for index in range(13)
        ]

    seed = _seed_state_report(tmp_path, run_id=44, records=alternating)
    result = build_report(seed["run_id"])
    _names, texts = _read_zip(result)
    html = texts["index.html"]
    payload = json.loads(texts["steps.json"])

    transitions = payload["environment"]["network"]["transitions"]
    assert len(transitions) == 12
    assert transitions[0] == {
        "ts": _iso(BOX + timedelta(seconds=2)),
        "from": "wifi",
        "to": "mobile",
    }
    ul = re.search(r'<ul class="env-transitions">(.*?)</ul>', html, flags=re.S)
    assert ul is not None
    assert ul.group(1).count("<li>") == 10
    assert "见 steps.json" not in ul.group(1)
    assert "另有 2 次见 steps.json" in html
    assert "网络切换（12 次）" in html

    # 域名记录带 result / duration_ms 时，请求表自动增加「结果 / 耗时」列。
    network_path = _write_jsonl(
        tmp_path / "run_network.jsonl",
        [
            {
                "ts": _iso(BOX + timedelta(seconds=0.5)),
                "host": "api.example.com",
                "port": 443,
                "scheme": "https",
                "result": "connected",
                "duration_ms": 182,
            },
            {
                "ts": _iso(BOX + timedelta(seconds=1.0)),
                "host": "slow.example.com",
                "port": 443,
                "scheme": "https",
                "result": "timeout",
                "duration_ms": 1200,
            },
        ],
    )
    with session_scope() as db:
        db.add(
            Artifact(
                run_id=seed["run_id"],
                step_result_id=None,
                kind="network",
                name="run-network",
                path=str(network_path),
                size=network_path.stat().st_size,
                created_at=_iso(BOX),
            )
        )
    # 去掉 device_state artifact，只验证网络列（避免环境卡干扰断言）。
    with session_scope() as db:
        artifact = db.scalars(
            select(Artifact).where(
                Artifact.run_id == seed["run_id"], Artifact.kind == "device_state"
            )
        ).one()
        db.delete(artifact)
    result2 = build_report(seed["run_id"])
    _names2, texts2 = _read_zip(result2)
    html2 = texts2["index.html"]
    payload2 = json.loads(texts2["steps.json"])

    assert "本次是域名模式记录：请求记录 host / port / scheme 与连接结果/耗时，不解密 TLS，因此没有方法、接口和 HTTP 状态。" in html2
    assert "成功状态" not in html2
    assert ">结果</th>" in html2 and ">耗时</th>" in html2
    assert "已连接" in html2 and "182 ms" in html2
    assert "超时" in html2 and "1200 ms" in html2
    network_timeline = payload2["steps"][0]["timeline"]["network"]
    assert [item["result"] for item in network_timeline] == ["connected", "timeout"]
    assert [item["duration_ms"] for item in network_timeline] == [182, 1200]
    assert payload2["environment"] is None


def test_build_report_run_level_device_state_full_file_in_zip_with_tail_preview(
    report_env, tmp_path: Path
) -> None:
    records = [
        _state_record(
            BOX + timedelta(seconds=index),
            "start" if index == 0 else "interval",
            storage=_storage(
                180000000 if index <= 10 else (181000000 if index <= 30 else 182000000),
                65536000 if index <= 10 else (65000000 if index <= 30 else 64000000),
            ),
            network=_net("wifi"),
            device={"model": "Xiaomi 15", "android": "16", "sdk": 36},
        )
        for index in range(45)
    ]
    seed = _seed_state_report(tmp_path, run_id=45, records=records)
    result = build_report(seed["run_id"])
    names, texts = _read_zip(result)
    html = texts["index.html"]
    payload = json.loads(texts["steps.json"])

    state_files = [name for name in names if name.startswith("device_state/")]
    assert len(state_files) == 1
    with zipfile.ZipFile(result["path"]) as archive:
        bundled = archive.read(state_files[0]).decode("utf-8")
    assert bundled == seed["device_state_path"].read_text(encoding="utf-8")
    assert len(bundled.splitlines()) == 45
    assert payload["environment"]["samples"] == 45
    assert payload["environment"]["storage"]["samples"] == 45
    assert "45 次 · 间隔 10 秒" in html
    assert "存储样本 45 个" not in html
    assert "存储剩余空间曲线" not in html
    assert "<polyline" not in html


def test_build_report_node_slice_device_state_goes_to_evidence_and_timeline(
    report_env, tmp_path: Path
) -> None:
    with session_scope() as db:
        db.add(
            Run(
                id=46,
                script_id="sc1",
                script_name="节点切片",
                device_serial="fake-1",
                status="failed",
                started_at=_iso(BOX),
                ended_at=_iso(BOX + timedelta(seconds=4)),
                total_steps=2,
                summary={"duration_ms": 4000, "passed_steps": 0, "failed_steps": 1},
            )
        )
        ok_step = StepResult(
            run_id=46,
            step_id="s1",
            step_name="打开应用",
            step_type="app",
            step_index=1,
            status="passed",
            duration_ms=1000,
            attempts=1,
            started_at=_iso(BOX),
            ended_at=_iso(BOX + timedelta(seconds=1)),
        )
        failed_step = StepResult(
            run_id=46,
            step_id="s2",
            step_name="点击登录",
            step_type="click",
            step_index=2,
            status="failed",
            duration_ms=1000,
            attempts=1,
            started_at=_iso(BOX + timedelta(seconds=1)),
            ended_at=_iso(BOX + timedelta(seconds=3)),
            error={"code": "TARGET_NOT_FOUND", "message": "找不到登录按钮"},
        )
        db.add_all([ok_step, failed_step])
        db.flush()
        slice_path = _write_jsonl(
            tmp_path / "s2_state.jsonl",
            [
                _state_record(
                    BOX + timedelta(seconds=3, milliseconds=500),
                    "step_fail",
                    step_id="s2",
                    node_address="2",
                    step_result_id=int(failed_step.id),
                    storage=_storage(181500000, 65386000),
                    network=_net("mobile"),
                )
            ],
        )
        db.add(
            Artifact(
                run_id=46,
                step_result_id=int(failed_step.id),
                kind="device_state",
                name="s2-fail-state",
                path=str(slice_path),
                size=slice_path.stat().st_size,
                created_at=_iso(BOX),
            )
        )

    result = build_report(46)
    names, texts = _read_zip(result)
    html = texts["index.html"]
    junit = texts["junit.xml"]
    payload = json.loads(texts["steps.json"])

    evidence = [name for name in names if name.startswith("evidence/")]
    assert len(evidence) == 1 and evidence[0].endswith(".jsonl")
    assert not any(name.startswith("device_state/") for name in names)
    steps = payload["steps"]
    assert [item["kind"] for item in steps[1]["evidence"]] == ["device_state"]
    assert steps[1]["evidence"][0]["records"] == 1
    assert steps[1]["evidence"][0]["preview"][0]["ts_short"] == _local_clock(
        BOX + timedelta(seconds=3, milliseconds=500)
    )
    assert steps[1]["timeline"]["device_state"][0]["trigger"] == "step_fail"
    assert steps[0]["timeline"]["device_state"] == []
    assert payload["environment"] is not None
    assert payload["environment"]["samples"] == 1
    assert "设备状态末尾" in html
    assert "设备状态 · s2-fail-state" in html
    assert "设备状态（本节点内变化，共 1 条" in html
    assert 'class="fail-row"' in html

    suite = ET.fromstring(junit)
    case = next(case for case in suite.findall("testcase") if "点击登录" in case.attrib["name"])
    system_out = case.findtext("system-out") or ""
    assert "--- device state（共 1 条，末尾预览）---" in system_out
    assert "--- device state（失败时刻）---" in system_out
    assert "失败时刻 · 存储剩余 62.4 GB (74%) · 移动网络" in system_out


def test_build_report_unassigned_device_state_and_empty_artifact(
    report_env, tmp_path: Path
) -> None:
    def with_late(_failed_id: int) -> list[dict[str, Any]]:
        records = _default_device_records(_failed_id)
        records.append(
            _state_record(
                BOX + timedelta(seconds=9),
                "interval",
                storage=_storage(183000000, 65286000),
                network=_net("none", airplane=True),
            )
        )
        return records

    seed = _seed_state_report(tmp_path, run_id=47, records=with_late)
    result = build_report(seed["run_id"])
    _names, texts = _read_zip(result)
    html = texts["index.html"]
    payload = json.loads(texts["steps.json"])
    assert payload["environment"]["samples"] == 8
    assert payload["environment"]["network"]["disconnected_samples"] == 1
    assert payload["environment"]["network"]["airplane_ever"] is True
    assert "断网样本 1 条" in html
    assert "检测到飞行模式" in html
    unassigned_html = html.split("节点外记录", 1)[1]
    assert "设备状态" in unassigned_html
    assert "存储剩余 62.3 GB (74%) · 无网络 · 飞行模式" in unassigned_html

    # artifact 存在但 JSONL 全是坏行：无有效样本 → environment=null，不渲染环境卡，zip 仍正常生成。
    broken = _seed_state_report(
        tmp_path,
        run_id=48,
        records=["not json", "[]", '{"trigger": "interval"}'],
        artifact_name="device state broken",
    )
    result2 = build_report(broken["run_id"])
    names2, texts2 = _read_zip(result2)
    html2 = texts2["index.html"]
    payload2 = json.loads(texts2["steps.json"])
    assert payload2["environment"] is None
    assert '<section class="env">' not in html2
    assert "<svg" not in html2
    assert "<polyline" not in html2
    assert "设备状态（本节点内变化" not in html2
    assert "状态 0" not in html2 and "状态 " not in html2
    assert len([name for name in names2 if name.startswith("device_state/")]) == 1
    assert all(step["timeline"]["device_state"] == [] for step in payload2["steps"])
    assert "--- device state" not in texts2["junit.xml"]


def test_junit_xml_directly_handles_device_state_map_without_evidence(tmp_path: Path) -> None:
    steps = [
        StepResult(
            id=1,
            run_id=1,
            step_id="s1",
            step_name="失败节点",
            step_type="click",
            step_index=0,
            status="failed",
            duration_ms=100,
            error={"code": "X", "message": "boom"},
            started_at=_iso(BOX),
            ended_at=_iso(BOX + timedelta(seconds=1)),
        )
    ]
    run = SimpleNamespace(id=1, script_name="junit", started_at=_iso(BOX), created_at=_iso(BOX))
    entries = _read_entries(
        tmp_path,
        [
            _state_record(BOX, "interval", storage=_storage(100, 900), network=_net("wifi")),
            _state_record(
                BOX + timedelta(seconds=1, milliseconds=500),
                "step_fail",
                storage=_storage(120, 880),
                network=_net("wifi"),
            ),
        ],
    )

    xml = _junit_xml(
        run,
        steps,
        {"failed_steps": 1, "error_steps": 0, "skipped_steps": 0, "duration_ms": 100},
        {},
        {1: entries},
    ).decode("utf-8")

    assert "--- device state（失败时刻）---" in xml
    assert "失败时刻 · 存储剩余 880 KB (74%) · Wi‑Fi" in xml

    # 没有设备状态样本：不追加 system-out。
    xml_empty = _junit_xml(
        run,
        steps,
        {"failed_steps": 1, "error_steps": 0, "skipped_steps": 0, "duration_ms": 100},
        {},
        {1: []},
    ).decode("utf-8")
    assert "system-out" not in xml_empty
    assert "device state" not in xml_empty
