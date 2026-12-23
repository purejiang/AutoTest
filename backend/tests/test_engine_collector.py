"""引擎与运行采集器/自动报告的集成测试（FakeDriver，不依赖真机）。"""

from __future__ import annotations

import json
import zipfile
from pathlib import Path

from sqlalchemy import select

from app.android.driver import CommandResult
from app.capture.sources import device_state
from app.db import session_scope
from app.errors import ApiError
from app.models import Report
from app.report import builder
from tests.test_runner_kits import (
    click_step,
    get_artifacts,
    get_events,
    get_steps,
    install_selectors,
    make_script,
    make_step,
    run_script,
)
from tests.test_runner_kits import runner_env as runner_env

_DEVICE_STATE_OUTPUT = "\n".join(
    [
        "@@MODEL",
        "Xiaomi 15",
        "@@RELEASE",
        "16",
        "@@SDK",
        "36",
        "@@DF",
        "Filesystem 1K-blocks Used Available Use% Mounted on",
        "/dev/block/dm-5 244000000 180000000 64000000 74% /data",
        "@@AIRPLANE",
        "0",
        "@@MOBILE",
        "1",
        "@@PROXY",
        "null",
        "@@CONN",
        "Active default network: 102",
        "NetworkAgentInfo{network{102} transports: TRANSPORT_WIFI}",
        "@@BATTERY",
        "level: 86",
        "AC powered: false",
        "USB powered: true",
        "Wireless powered: false",
    ]
)


def _device_state_records(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def _event_types(run_id: int) -> list[str]:
    return [str(event["type"]) for event in get_events(run_id)]


def test_auto_report_generated_after_release_before_run_finished(runner_env, monkeypatch):
    install_selectors(monkeypatch)
    observed: dict[str, object] = {}
    original = builder.build_report

    def wrapped(run_id: int, include_video: bool = False):
        observed["include_video"] = include_video
        observed["released_before_report"] = ("fake-test", "run", str(run_id)) in runner_env.releases
        observed["events_before_report"] = _event_types(run_id)
        result = original(run_id, include_video=include_video)
        observed["report_exists_before_finished"] = (
            Path(result["path"]).is_file()
            and "run_finished" not in observed["events_before_report"]  # type: ignore[operator]
        )
        return result

    monkeypatch.setattr(builder, "build_report", wrapped)
    run_id, run = run_script(make_script([click_step("s1")]))

    assert run["status"] == "succeeded"
    assert observed["include_video"] is False
    assert observed["released_before_report"] is True
    assert "run_finished" not in observed["events_before_report"]  # type: ignore[operator]
    assert observed["report_exists_before_finished"] is True
    events = get_events(run_id)
    types = [event["type"] for event in events]
    assert "report_failed" not in types
    assert "run_finished" in types
    with session_scope() as db:
        reports = list(db.scalars(select(Report).where(Report.run_id == run_id)))
    assert len(reports) == 1
    assert reports[0].status == "ready"
    assert Path(reports[0].path).is_file()


def test_auto_report_can_be_disabled(runner_env, monkeypatch):
    install_selectors(monkeypatch)
    runner_env.configure({"report.auto_generate": False})
    run_id, run = run_script(make_script([click_step("s1")]))
    assert run["status"] == "succeeded"
    with session_scope() as db:
        assert list(db.scalars(select(Report).where(Report.run_id == run_id))) == []
    assert "report_failed" not in _event_types(run_id)


def test_auto_report_failure_does_not_change_run_or_skip_finish(runner_env, monkeypatch):
    install_selectors(monkeypatch)

    def failing(run_id: int, include_video: bool = False):
        raise ApiError("INVALID_ARGUMENT", "报告超过 500 MB 上限", {"run_id": run_id})

    monkeypatch.setattr(builder, "build_report", failing)
    run_id, run = run_script(make_script([click_step("s1")]))

    assert run["status"] == "succeeded"
    assert run["ended_at"]
    events = get_events(run_id)
    types = [event["type"] for event in events]
    assert "run_finished" in types
    failed = next(event for event in events if event["type"] == "report_failed")
    assert failed["payload"]["code"] == "INVALID_ARGUMENT"
    assert "上限" in failed["payload"]["message"]
    with session_scope() as db:
        assert list(db.scalars(select(Report).where(Report.run_id == run_id))) == []
    assert ("fake-test", "run", str(run_id)) in runner_env.releases
    assert run["summary"]["passed_steps"] == 1


def test_auto_report_unexpected_exception_uses_internal_code(runner_env, monkeypatch):
    install_selectors(monkeypatch)

    def boom(run_id: int, include_video: bool = False):
        raise RuntimeError("disk exploded")

    monkeypatch.setattr(builder, "build_report", boom)
    run_id, run = run_script(make_script([click_step("s1")]))
    assert run["status"] == "succeeded"
    failed = [event for event in get_events(run_id) if event["type"] == "report_failed"]
    assert len(failed) == 1
    assert failed[0]["payload"]["code"] == "INTERNAL"
    assert "disk exploded" in failed[0]["payload"]["message"]
    assert "run_finished" in _event_types(run_id)


def test_run_with_device_state_creates_artifact_capture_summary_and_report(
    runner_env, monkeypatch
):
    install_selectors(monkeypatch)
    runner_env.configure({"capture.device_state.interval_s": 0})
    calls: list[tuple[list[str], float]] = []

    def stub_adb(args: list[str], timeout_s: float = 15):
        calls.append((list(args), timeout_s))
        return CommandResult(0, _DEVICE_STATE_OUTPUT, "")

    monkeypatch.setattr(device_state, "_run_adb", stub_adb)
    run_id, run = run_script(make_script([click_step("s1")]), serial="device-1")
    assert run["status"] == "succeeded"

    artifacts = [item for item in get_artifacts(run_id) if item.kind == "device_state"]
    assert len(artifacts) == 1
    artifact = artifacts[0]
    assert Path(artifact.path).is_file()
    assert artifact.meta["samples"] == 2  # interval_s=0：仅 start/end
    assert artifact.meta["device"]["model"] == "Xiaomi 15"
    records = _device_state_records(Path(artifact.path))
    assert [record["trigger"] for record in records] == ["start", "end"]
    assert records[0]["device"] == {"model": "Xiaomi 15", "android": "16", "sdk": 36}
    assert records[0]["storage"] == {
        "total_kb": 244000000,
        "used_kb": 180000000,
        "free_kb": 64000000,
        "use_pct": 74,
    }
    assert records[0]["network"]["type"] == "wifi"
    assert records[0]["network"]["proxy"] is None
    assert records[0]["battery"] == {"level": 86, "charging": True}
    # 一次批量 shell 往返，开始基线一次 + 结束样本一次
    assert len(calls) == 2
    assert all(args[:3] == ["-s", "device-1", "shell"] for args, _timeout in calls)

    events = get_events(run_id)
    summary_event = next(event for event in events if event["type"] == "capture_summary")
    channels = summary_event["payload"]["channels"]
    assert channels["device_state"]["started"] is True
    assert channels["device_state"]["samples"] == 2
    assert channels["device_state"]["artifact_id"] == artifact.id
    assert channels["logcat"]["started"] is False
    assert channels["network"]["started"] is False
    assert summary_event["payload"]["errors"] == []

    with session_scope() as db:
        report = db.scalars(select(Report).where(Report.run_id == run_id)).one()
    with zipfile.ZipFile(report.path) as archive:
        html = archive.read("index.html").decode("utf-8")
        steps_payload = json.loads(archive.read("steps.json").decode("utf-8"))
        names = archive.namelist()
    assert "运行环境" in html
    assert "Xiaomi 15" in html
    assert "<svg" in html and "<polyline" in html
    assert steps_payload["environment"]["samples"] == 2
    assert steps_payload["environment"]["storage"]["start_used_kb"] == 180000000
    assert steps_payload["environment"]["storage"]["end_used_kb"] == 180000000
    assert steps_payload["environment"]["network"]["start_type"] == "wifi"
    assert any(name.startswith("device_state/") for name in names)


def test_failed_node_appends_step_fail_snapshot_and_report_renders_it(
    runner_env, monkeypatch
):
    stub = install_selectors(monkeypatch)
    stub.check_result = False
    runner_env.configure({"capture.device_state.interval_s": 0})
    monkeypatch.setattr(
        device_state,
        "_run_adb",
        lambda args, timeout_s=15: CommandResult(0, _DEVICE_STATE_OUTPUT, ""),
    )
    script = make_script(
        [
            make_step(
                "a1",
                "assert",
                {"kind": "exists", "target": {"by": "text", "value": "登录"}},
                screenshot_on_fail=False,
            )
        ]
    )
    run_id, run = run_script(script, serial="device-fail")
    assert run["status"] == "failed"
    step = get_steps(run_id)[0]
    artifact = next(item for item in get_artifacts(run_id) if item.kind == "device_state")
    records = _device_state_records(Path(artifact.path))
    assert [record["trigger"] for record in records] == ["start", "step_fail", "end"]
    snap = records[1]
    assert snap["step_id"] == "a1"
    assert snap["step_result_id"] == step["id"]
    assert snap["node_address"] == "1"
    assert artifact.meta["samples"] == 3

    with session_scope() as db:
        report = db.scalars(select(Report).where(Report.run_id == run_id)).one()
    with zipfile.ZipFile(report.path) as archive:
        html = archive.read("index.html").decode("utf-8")
        junit = archive.read("junit.xml").decode("utf-8")
        steps_payload = json.loads(archive.read("steps.json").decode("utf-8"))
    assert "--- device state（失败时刻）---" in junit
    assert "设备状态（本节点内变化" in html
    step_view = steps_payload["steps"][0]
    assert step_view["timeline"]["device_state"]
    assert "step_fail" in [item.get("trigger") for item in step_view["timeline"]["device_state"]]
    assert "失败时刻" in html


def test_device_state_disabled_globally_or_by_script_skips_adb_and_artifact(
    runner_env, monkeypatch
):
    install_selectors(monkeypatch)
    calls: list[object] = []
    monkeypatch.setattr(
        device_state,
        "_run_adb",
        lambda *args, **kwargs: calls.append((args, kwargs)) or CommandResult(0, "", ""),
    )

    runner_env.configure({"capture.device_state.enabled": False, "capture.device_state.interval_s": 0})
    run_id, run = run_script(make_script([click_step("s1")]), serial="device-off")
    assert run["status"] == "succeeded"
    assert [item for item in get_artifacts(run_id) if item.kind == "device_state"] == []
    with session_scope() as db:
        report = db.scalars(select(Report).where(Report.run_id == run_id)).one()
    with zipfile.ZipFile(report.path) as archive:
        html = archive.read("index.html").decode("utf-8")
        steps_payload = json.loads(archive.read("steps.json").decode("utf-8"))
    assert '<section class="env">' not in html
    assert steps_payload["environment"] is None

    runner_env.configure({"capture.device_state.interval_s": 0})
    run_id2, run2 = run_script(
        make_script(
            [click_step("s1")],
            settings={"device_state": False},
        ),
        serial="device-off-2",
    )
    assert run2["status"] == "succeeded"
    assert [item for item in get_artifacts(run_id2) if item.kind == "device_state"] == []
    assert calls == []
    summary = next(event for event in get_events(run_id) if event["type"] == "capture_summary")
    assert summary["payload"]["channels"]["device_state"]["started"] is False
