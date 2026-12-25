"""统一采集器：启动/停止顺序、失败隔离、幂等、caption_summary、状态还原与四源集成。

使用假 source / 假 adb / 假 logcat 进程；不依赖真机或外部网络。
"""

from __future__ import annotations

import json
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from sqlalchemy import select

from app import config
from app.android.driver import CommandResult
from app.artifacts import artifact_row
from app.capture import collector, logcat, network
from app.capture.collector import (
    RunCaptureContext,
    StepFailureContext,
)
from app.capture.sources import device_state, metrics
from app.db import session_scope
from app.models import Artifact, Run, RunEvent


class FakeSource:
    def __init__(
        self,
        name: str,
        events: list[tuple],
        *,
        start_result: object = "handle",
        start_error: Exception | None = None,
        stop_result: dict | None = None,
        stop_error: Exception | None = None,
        snapshot_result: object = None,
        snapshot_error: Exception | None = None,
        status_result: dict | None = None,
        status_error: Exception | None = None,
    ) -> None:
        self.name = name
        self.events = events
        self.start_result = start_result
        self.start_error = start_error
        self.stop_result = stop_result
        self.stop_error = stop_error
        self.snapshot_result = snapshot_result
        self.snapshot_error = snapshot_error
        self.status_result = status_result
        self.status_error = status_error

    def wants(self, script_settings) -> bool:
        return True

    def start(self, ctx):
        self.events.append(("start", self.name, ctx.run_id, ctx.serial))
        if self.start_error is not None:
            raise self.start_error
        result = self.start_result
        if result == "handle":
            return f"h-{self.name}"
        return result

    def stop(self, handle):
        self.events.append(("stop", self.name, handle))
        if self.stop_error is not None:
            raise self.stop_error
        return self.stop_result

    def snapshot(self, ctx, step_ctx):
        self.events.append(("snapshot", self.name, ctx.run_id, step_ctx.step_result_id))
        if self.snapshot_error is not None:
            raise self.snapshot_error
        return self.snapshot_result

    def status(self, ctx):
        self.events.append(("status", self.name, ctx.run_id))
        if self.status_error is not None:
            raise self.status_error
        return dict(self.status_result or {})


@pytest.fixture()
def cap_env(tmp_path, temp_db):
    config.reset_to_defaults()
    config.set_file_layer({"runtime.data_dir": str(tmp_path / "data")})
    collector.reset_for_tests()
    logcat._ACTIVE.clear()
    logcat._LAST.clear()
    network._ACTIVE.clear()
    network._LAST.clear()
    network._PROXY = None
    device_state._ACTIVE.clear()
    device_state._LATEST.clear()
    yield tmp_path
    for run_id in list(collector._ACTIVE):
        collector.shutdown(run_id)
    collector.reset_for_tests()
    logcat.shutdown_all()
    logcat._ACTIVE.clear()
    logcat._LAST.clear()
    network.shutdown_all()
    network._ACTIVE.clear()
    network._LAST.clear()
    network._PROXY = None
    device_state.shutdown_all()
    device_state._ACTIVE.clear()
    device_state._LATEST.clear()
    config.reset_to_defaults()


def _insert_run(
    run_id: int,
    serial: str = "device-1",
    settings: dict | None = None,
) -> None:
    snapshot = {"settings": settings} if settings is not None else None
    with session_scope() as db:
        db.add(
            Run(
                id=run_id,
                script_name="capture",
                device_serial=serial,
                script_snapshot=snapshot,
                status="running",
            )
        )


def _summary_events(run_id: int) -> list[RunEvent]:
    with session_scope() as db:
        return list(
            db.scalars(
                select(RunEvent).where(
                    RunEvent.run_id == run_id,
                    RunEvent.type == "capture_summary",
                )
            )
        )


def _all_artifacts(run_id: int | None = None) -> list[Artifact]:
    with session_scope() as db:
        stmt = select(Artifact)
        if run_id is not None:
            stmt = stmt.where(Artifact.run_id == run_id)
        return list(db.scalars(stmt))


# ---------------------------------------------------------------- 顺序 / 幂等 / 摘要
def test_attach_start_order_shutdown_reverse_idempotent_and_summary(cap_env, monkeypatch) -> None:
    events: list[tuple] = []
    sources = [
        FakeSource("device_state", events),
        FakeSource("metrics", events),
        FakeSource("logcat", events),
        FakeSource("network", events),
    ]
    monkeypatch.setattr(collector, "DEFAULT_SOURCES", tuple(sources))
    _insert_run(10, "dev-1")

    first = collector.attach(10, "dev-1", {"device_state": True, "logcat": True})
    second = collector.attach(10, "dev-1", {"ignored": True})
    assert second is first
    assert collector.active(10) is True
    assert [e[1] for e in events] == ["device_state", "metrics", "logcat", "network"]
    assert set(first.handles) == {"device_state", "metrics", "logcat", "network"}
    assert first.handles["logcat"].result == "h-logcat"
    assert first.handles["logcat"].started is True
    assert _summary_events(10) == []

    collector.shutdown(10, "dev-1")
    assert collector.active(10) is False
    stops = [e for e in events if e[0] == "stop"]
    assert [e[1] for e in stops] == ["network", "logcat", "metrics", "device_state"]
    assert [e[2] for e in stops] == ["h-network", "h-logcat", "h-metrics", "h-device_state"]
    assert events[-1][0] == "stop"

    # shutdown 幂等：再次调用不再 stop/发事件
    before = len(events)
    collector.shutdown(10, "dev-1")
    assert len(events) == before
    assert len(_summary_events(10)) == 1

    event = _summary_events(10)[0]
    payload = event.payload or {}
    assert payload["run_id"] == 10
    assert payload["serial"] == "dev-1"
    assert set(payload["channels"]) == {"logcat", "network", "device_state", "metrics"}
    assert payload["errors"] == []
    for channel in payload["channels"].values():
        assert set(channel) >= {
            "started",
            "artifact_id",
            "started_at",
            "ended_at",
            "path",
            "size",
            "error",
        }
        assert channel["started"] is True
        assert channel["artifact_id"] is None
        assert channel["path"] is None
        assert channel["size"] == 0
        assert channel["error"] is None
        assert channel["started_at"] is None
        assert channel["ended_at"]
    assert payload["channels"]["logcat"]["lines"] == 0
    assert payload["channels"]["network"]["domain_count"] == 0
    assert payload["channels"]["network"]["record_count"] == 0
    assert payload["channels"]["device_state"]["samples"] == 0
    assert payload["channels"]["metrics"]["samples"] == 0
    assert payload["channels"]["metrics"]["app_fps_samples"] == 0
    assert payload["channels"]["metrics"]["mirror_fps_samples"] == 0

    state = collector.status(10)
    assert state["run_id"] == 10
    assert state["serial"] == "dev-1"
    assert state["active"] is False
    assert set(state["channels"]) == {"logcat", "network", "device_state", "metrics"}
    for channel in state["channels"].values():
        assert channel["requested"] is True
        assert channel["active"] is False


def test_start_failure_isolated_others_continue_and_errors_recorded(cap_env, monkeypatch) -> None:
    events: list[tuple] = []
    sources = [
        FakeSource("device_state", events, start_error=RuntimeError("baseline boom")),
        FakeSource("logcat", events),
        FakeSource("network", events),
    ]
    monkeypatch.setattr(collector, "DEFAULT_SOURCES", tuple(sources))
    _insert_run(11, "dev-1")

    inst = collector.attach(11, "dev-1", None)
    assert collector.active(11) is True
    assert [e[1] for e in events] == ["device_state", "logcat", "network"]
    assert inst.handles["device_state"].started is False
    assert inst.handles["device_state"].result is None
    assert inst.handles["logcat"].started is True

    collector.shutdown(11, "dev-1")
    stops = [e for e in events if e[0] == "stop"]
    assert [e[1] for e in stops] == ["network", "logcat", "device_state"]
    assert stops[-1][2] is None  # 启动失败的源 stop 仍被调用（handle=None）

    payload = (_summary_events(11)[0].payload) or {}
    assert payload["errors"] == [{"source": "device_state", "message": "baseline boom"}]
    assert payload["channels"]["device_state"]["started"] is False
    assert payload["channels"]["device_state"]["error"] == "baseline boom"
    assert payload["channels"]["logcat"]["started"] is True
    assert payload["channels"]["logcat"]["error"] is None
    assert payload["channels"]["network"]["started"] is True

    state = collector.status(11)
    assert state["active"] is False
    assert state["channels"]["device_state"]["requested"] is False
    assert state["channels"]["device_state"]["error"] == "baseline boom"
    assert state["channels"]["logcat"]["requested"] is True


def test_stop_failure_isolated_other_sources_still_stop_and_event_emitted(
    cap_env, monkeypatch
) -> None:
    events: list[tuple] = []
    sources = [
        FakeSource("device_state", events),
        FakeSource("logcat", events),
        FakeSource(
            "network",
            events,
            stop_error=RuntimeError("restore proxy failed"),
            stop_result={"started": True, "record_count": 3, "domain_count": 2},
        ),
    ]
    monkeypatch.setattr(collector, "DEFAULT_SOURCES", tuple(sources))
    _insert_run(12, "dev-1")
    collector.attach(12, "dev-1", None)
    collector.shutdown(12, "dev-1")
    assert collector.active(12) is False
    stops = [e[1] for e in events if e[0] == "stop"]
    assert stops == ["network", "logcat", "device_state"]
    assert len(_summary_events(12)) == 1
    payload = _summary_events(12)[0].payload or {}
    assert payload["errors"] == [{"source": "network", "message": "restore proxy failed"}]
    assert payload["channels"]["network"]["started"] is True
    assert payload["channels"]["network"]["error"] == "restore proxy failed"
    assert payload["channels"]["network"]["record_count"] == 0
    assert payload["channels"]["network"]["domain_count"] == 0
    assert payload["channels"]["logcat"]["error"] is None
    assert payload["channels"]["device_state"]["error"] is None


def test_summary_emitted_even_when_all_channels_disabled_and_legacy_hooks_hit(
    cap_env, monkeypatch
) -> None:
    """默认源 + 开关全关：仍调用旧 attach/stop 钩子（monkeypatch 命中）并发 capture_summary。"""
    calls: list[tuple] = []
    monkeypatch.setattr(
        logcat,
        "attach_if_needed",
        lambda run_id, settings=None, **kwargs: calls.append(
            ("logcat-attach", run_id, getattr(settings, "logcat", "missing"))
        ),
    )
    monkeypatch.setattr(
        logcat,
        "stop_run_capture",
        lambda run_id, serial=None: calls.append(("logcat-stop", run_id, serial)),
    )
    monkeypatch.setattr(
        network,
        "attach_if_needed",
        lambda run_id, settings=None: calls.append(
            ("network-attach", run_id, getattr(settings, "network_capture", "missing"))
        ),
    )
    monkeypatch.setattr(
        network,
        "stop_run_capture",
        lambda run_id, serial=None: calls.append(("network-stop", run_id, serial)),
    )

    def no_adb(*args, **kwargs):
        raise AssertionError("fake serial must not trigger adb for device_state")

    monkeypatch.setattr(device_state, "_run_adb", no_adb)
    _insert_run(13, "fake-test")
    settings = SimpleNamespace(logcat=False, network_capture=False, device_state=False)
    collector.attach(13, "fake-test", settings)
    assert ("logcat-attach", 13, False) in calls
    assert ("network-attach", 13, False) in calls
    collector.shutdown(13, "fake-test")
    assert ("logcat-stop", 13, "fake-test") in calls
    assert ("network-stop", 13, "fake-test") in calls

    payload = _summary_events(13)[0].payload or {}
    assert payload["run_id"] == 13
    assert payload["serial"] == "fake-test"
    assert payload["errors"] == []
    for channel in payload["channels"].values():
        assert channel["started"] is False
        assert channel["artifact_id"] is None
        assert channel["path"] is None
        assert channel["size"] == 0
        assert channel["error"] is None
    state = collector.status(13)
    assert state["active"] is False
    assert all(not ch["requested"] for ch in state["channels"].values())


# ---------------------------------------------------------------- 状态
def test_status_active_aggregates_live_source_status(cap_env, monkeypatch) -> None:
    events: list[tuple] = []
    sources = [
        FakeSource(
            "device_state",
            events,
            status_result={
                "enabled": True,
                "requested": True,
                "active": True,
                "samples": 4,
                "path": "/tmp/state.jsonl",
                "size": 512,
            },
        ),
        FakeSource(
            "logcat",
            events,
            status_result={
                "enabled": False,
                "requested": True,
                "active": True,
                "lines": 12,
                "path": None,
                "size": 0,
            },
        ),
        FakeSource("network", events, status_error=RuntimeError("status boom")),
    ]
    monkeypatch.setattr(collector, "DEFAULT_SOURCES", tuple(sources))
    _insert_run(14, "dev-14")
    collector.attach(14, "dev-14", None)
    state = collector.status(14)
    assert state["run_id"] == 14
    assert state["serial"] == "dev-14"
    assert state["active"] is True
    assert set(state["channels"]) == {"logcat", "network", "device_state", "metrics"}
    assert state["channels"]["device_state"]["samples"] == 4
    assert state["channels"]["device_state"]["active"] is True
    assert state["channels"]["logcat"]["lines"] == 12
    assert state["channels"]["logcat"]["enabled"] is False
    # 单个源 status 异常降级为空通道，不影响其他源
    net_channel = state["channels"]["network"]
    assert net_channel["active"] is False
    assert net_channel["record_count"] == 0
    assert net_channel["domain_count"] == 0
    assert net_channel["path"] is None
    assert net_channel["size"] == 0
    collector.shutdown(14, "dev-14")


def test_status_uncollected_missing_run_and_db_reconstruction(cap_env, tmp_path) -> None:
    _insert_run(15, "dev-15")
    state = collector.status(15)
    assert state == {
        "run_id": 15,
        "serial": "dev-15",
        "active": False,
        "channels": {
            "logcat": {
                "enabled": False,
                "requested": False,
                "active": False,
                "path": None,
                "size": 0,
                "artifact_id": None,
                "started_at": None,
                "ended_at": None,
                "error": None,
                "lines": 0,
            },
            "network": {
                "enabled": False,
                "requested": False,
                "active": False,
                "path": None,
                "size": 0,
                "artifact_id": None,
                "started_at": None,
                "ended_at": None,
                "error": None,
                "domain_count": 0,
                "record_count": 0,
            },
            "device_state": {
                "enabled": True,
                "requested": False,
                "active": False,
                "path": None,
                "size": 0,
                "artifact_id": None,
                "started_at": None,
                "ended_at": None,
                "error": None,
                "samples": 0,
            },
            "metrics": {
                "enabled": True,
                "requested": False,
                "active": False,
                "path": None,
                "size": 0,
                "artifact_id": None,
                "started_at": None,
                "ended_at": None,
                "error": None,
                "samples": 0,
                "app_fps_samples": 0,
                "mirror_fps_samples": 0,
                "app_fps_interval_s": 5,
                "mirror_fps_interval_s": 1,
            },
        },
    }

    missing = collector.status(9999)
    assert missing["run_id"] == 9999
    assert missing["serial"] == ""
    assert missing["active"] is False
    assert set(missing["channels"]) == {"logcat", "network", "device_state", "metrics"}
    assert all(not ch["requested"] and not ch["active"] for ch in missing["channels"].values())

    # 进程重启后无内存：从 DB Run + 最新运行级 Artifact 还原计数/路径/size
    _insert_run(16, "dev-16")
    _insert_run(17, "dev-17")
    files = {}
    for name in ("logcat", "network", "device_state", "metrics"):
        path = tmp_path / f"{name}.dat"
        path.write_text("x" * 10, encoding="utf-8")
        files[name] = path
    with session_scope() as db:
        db.add_all(
            [
                artifact_row(
                    run_id=16,
                    step_result_id=None,
                    kind="logcat",
                    name="logcat dev-16",
                    path=files["logcat"],
                    meta={"serial": "dev-16", "lines": 42, "started_at": "2026-01-01T00:00:00.000+00:00"},
                ),
                artifact_row(
                    run_id=16,
                    step_result_id=None,
                    kind="network",
                    name="network dev-16",
                    path=files["network"],
                    meta={
                        "serial": "dev-16",
                        "record_count": 9,
                        "domain_count": 3,
                        "started_at": "2026-01-01T00:00:01.000+00:00",
                    },
                ),
                artifact_row(
                    run_id=16,
                    step_result_id=None,
                    kind="device_state",
                    name="device state dev-16",
                    path=files["device_state"],
                    meta={
                        "serial": "dev-16",
                        "samples": 5,
                        "started_at": "2026-01-01T00:00:02.000+00:00",
                    },
                ),
                artifact_row(
                    run_id=16,
                    step_result_id=None,
                    kind="metrics",
                    name="metrics dev-16",
                    path=files["metrics"],
                    meta={
                        "serial": "dev-16",
                        "samples": 11,
                        "app_fps_samples": 3,
                        "mirror_fps_samples": 8,
                        "started_at": "2026-01-01T00:00:02.000+00:00",
                    },
                ),
                # 节点失败 evidence 切片不应被当成运行级采集
                artifact_row(
                    run_id=17,
                    step_result_id=5,
                    kind="logcat",
                    name="1_a1-fail-logcat",
                    path=files["logcat"],
                    meta={"reason": "step_failure", "lines": 1},
                ),
            ]
        )
    collector.reset_for_tests()

    restored = collector.status(16)
    assert restored["serial"] == "dev-16"
    assert restored["active"] is False
    log_ch = restored["channels"]["logcat"]
    assert log_ch["requested"] is True
    assert log_ch["lines"] == 42
    assert log_ch["path"] == str(files["logcat"])
    assert log_ch["size"] == 10
    assert log_ch["artifact_id"] is not None
    net_ch = restored["channels"]["network"]
    assert net_ch["requested"] is True
    assert net_ch["record_count"] == 9
    assert net_ch["domain_count"] == 3
    assert net_ch["path"] == str(files["network"])
    ds_ch = restored["channels"]["device_state"]
    assert ds_ch["requested"] is True
    assert ds_ch["samples"] == 5
    assert ds_ch["path"] == str(files["device_state"])
    mt_ch = restored["channels"]["metrics"]
    assert mt_ch["requested"] is True
    assert mt_ch["samples"] == 11
    assert mt_ch["app_fps_samples"] == 3
    assert mt_ch["mirror_fps_samples"] == 8
    assert mt_ch["path"] == str(files["metrics"])

    only_evidence = collector.status(17)
    assert only_evidence["channels"]["logcat"]["requested"] is False
    assert only_evidence["channels"]["logcat"]["lines"] == 0
    assert only_evidence["channels"]["logcat"]["path"] is None


# ---------------------------------------------------------------- 失败快照入口
def test_on_step_failure_uses_active_collector_sources_and_isolates(cap_env, monkeypatch, tmp_path) -> None:
    events: list[tuple] = []
    artifact_path = tmp_path / "slice.log"
    artifact_path.write_text("x", encoding="utf-8")
    slice_row = artifact_row(
        run_id=20,
        step_result_id=31,
        kind="logcat",
        name="1_a1-fail-logcat",
        path=artifact_path,
        meta={"reason": "step_failure"},
    )
    sources = [
        FakeSource(
            "device_state",
            events,
            snapshot_result=[],
        ),
        FakeSource("logcat", events, snapshot_result=[slice_row]),
        FakeSource("network", events, snapshot_error=RuntimeError("snapshot boom")),
    ]
    monkeypatch.setattr(collector, "DEFAULT_SOURCES", tuple(sources))
    _insert_run(20, "dev-20")
    collector.attach(20, "dev-20", None)
    step_ctx = StepFailureContext(
        step=SimpleNamespace(id="a1"),
        step_result_id=31,
        started_iso="2026-01-01T00:00:00.000+00:00",
        address="1",
    )
    result = collector.on_step_failure(20, "dev-20", step_ctx)
    assert result == [slice_row]
    assert [e[1] for e in events if e[0] == "snapshot"] == [
        "device_state",
        "logcat",
        "network",
    ]
    assert _all_artifacts(20) == []  # 返回的 Artifact 行不落库，由调用方统一入库
    inst = collector._ACTIVE[20]
    assert any(err["source"] == "network" and "snapshot boom" in err["message"] for err in inst.errors)
    collector.shutdown(20, "dev-20")
    payload = _summary_events(20)[0].payload or {}
    assert any(err["source"] == "network" for err in payload["errors"])


def test_on_step_failure_fallback_builds_ctx_from_db_and_isolates(cap_env, monkeypatch) -> None:
    seen: list[tuple] = []
    events: list[tuple] = []

    class RecordingSource(FakeSource):
        def snapshot(self, ctx, step_ctx):
            seen.append((self.name, ctx.run_id, ctx.serial, ctx.script_settings))
            return super().snapshot(ctx, step_ctx)

    sources = [
        RecordingSource("device_state", events, snapshot_error=RuntimeError("state boom")),
        RecordingSource("logcat", events, snapshot_result=["logcat-row"]),
        RecordingSource("network", events, snapshot_result=None),
    ]
    monkeypatch.setattr(collector, "DEFAULT_SOURCES", tuple(sources))
    settings = {"logcat": True, "device_state": False}
    _insert_run(21, "db-serial", settings)
    step_ctx = StepFailureContext(
        step=SimpleNamespace(id="a1"),
        step_result_id=41,
        started_iso="2026-01-01T00:00:00.000+00:00",
        address="1",
    )
    # serial 传 None：应从 DB Run 还原 serial 与 script_snapshot.settings
    result = collector.on_step_failure(21, None, step_ctx)
    assert result == ["logcat-row"]
    assert seen == [
        ("device_state", 21, "db-serial", settings),
        ("logcat", 21, "db-serial", settings),
        ("network", 21, "db-serial", settings),
    ]
    assert collector.status(21)["serial"] == "db-serial"


def test_runnerctx_and_protocol_shape() -> None:
    ctx = RunCaptureContext(1, "s", {"logcat": True}, ["pkg"])
    assert (ctx.run_id, ctx.serial, ctx.script_settings, ctx.logcat_packages) == (
        1,
        "s",
        {"logcat": True},
        ["pkg"],
    )
    assert isinstance(logcat.logcat_source, collector.CaptureSource)
    assert isinstance(network.network_source, collector.CaptureSource)
    assert isinstance(device_state.device_state_source, collector.CaptureSource)
    assert collector.DEFAULT_SOURCES == (
        device_state.device_state_source,
        metrics.metrics_source,
        logcat.logcat_source,
        network.network_source,
    )


# ---------------------------------------------------------------- 四源真实集成
class _FakeStream:
    def __init__(self, lines: list[str]) -> None:
        self._it = iter(lines)
        self._gate = threading.Event()

    def __iter__(self):
        return self

    def __next__(self) -> str:
        try:
            return next(self._it)
        except StopIteration:
            self._gate.wait(5)
            raise StopIteration from None

    def open(self) -> None:
        self._gate.set()


class _FakeLogcatProcess:
    def __init__(self, lines: list[str]) -> None:
        self.stdout = _FakeStream(lines)
        self.terminated = False

    def terminate(self) -> None:
        self.terminated = True
        self.stdout.open()

    def kill(self) -> None:
        self.terminate()

    def wait(self, timeout: float | None = None) -> int:
        return 0


class _StubAdb:
    def __init__(self) -> None:
        self.calls: list[list[str]] = []

    def run_adb(self, args: list[str], timeout_s: float = 15) -> CommandResult:
        self.calls.append(list(args))
        if "get" in args and "http_proxy" in args:
            return CommandResult(0, "null\n", "")
        return CommandResult(0, "", "")


def _wait_for(predicate, timeout: float = 3.0, message: str = "condition"):
    deadline = time.time() + timeout
    while time.time() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(0.01)
    raise AssertionError(f"timeout waiting for {message}")


def test_four_real_sources_capture_summary_and_status(cap_env, monkeypatch) -> None:
    config.set_file_layer(
        {
            "runtime.data_dir": str(config.data_dir()),
            "capture.logcat_auto_attach": True,
            "capture.network.enabled": True,
            "capture.network.port": 0,
            "capture.device_state.enabled": True,
            "capture.device_state.interval_s": 0,
            "capture.app_fps.interval_s": 1,
        }
    )
    _insert_run(30, "device-1", {"logcat": True, "network_capture": True, "device_state": True})
    process = _FakeLogcatProcess(["line-1", "line-2"])
    monkeypatch.setattr(logcat, "_spawn_logcat", lambda serial: process)
    stub = _StubAdb()
    monkeypatch.setattr(network, "_adb_module", lambda: stub)
    raw_state = (
        "@@MODEL\nPixel 9\n@@RELEASE\n15\n@@SDK\n35\n"
        "@@DF\nFilesystem 1K-blocks Used Available Use% Mounted on\n"
        "/dev/block/dm-1 1000 400 600 40% /data\n"
        "@@AIRPLANE\n0\n@@MOBILE\n1\n@@PROXY\nnull\n"
        "@@CONN\nActive default network: none\n@@BATTERY\n  level: 77\n"
    )
    monkeypatch.setattr(
        device_state,
        "_run_adb",
        lambda args, timeout_s=15: SimpleNamespace(code=0, stdout=raw_state, stderr=""),
    )
    raw_sf = (
        "@@FOCUS\nmCurrentFocus=Window{abc u0 com.example.app/.MainActivity}\n"
        "@@PKG\ncom.example.app\n"
        "@@SF\nSurfaceFlinger TimeStats:\n"
        "layerName = SurfaceView[com.example.app/.MainActivity](BLAST)#1\n"
        "totalFrames = 600\n"
        "averageFPS = 60.000\n"
        "present2present histogram is as below:\n"
        "16ms=598 50ms=2\n"
    )
    monkeypatch.setattr(
        metrics,
        "_run_adb",
        lambda args, timeout_s=3: SimpleNamespace(code=0, stdout=raw_sf, stderr=""),
    )

    settings = SimpleNamespace(logcat=True, network_capture=True, device_state=True)
    inst = collector.attach(30, "device-1", settings, logcat_packages=[])
    assert set(inst.handles) == {"device_state", "metrics", "logcat", "network"}
    assert all(h.started for h in inst.handles.values())
    _wait_for(
        lambda: logcat.active_capture("device-1") is not None
        and logcat.active_capture("device-1").lines >= 2,
        message="logcat lines",
    )
    active_state = collector.status(30)
    assert active_state["active"] is True
    assert active_state["channels"]["logcat"]["active"] is True
    assert active_state["channels"]["logcat"]["lines"] == 2
    assert active_state["channels"]["network"]["active"] is True
    assert active_state["channels"]["device_state"]["active"] is True
    assert active_state["channels"]["device_state"]["samples"] >= 1
    assert active_state["channels"]["metrics"]["active"] is True
    assert collector.owns_capture("logcat", 30) is True
    assert collector.owns_capture("network", 30) is True
    assert collector.owns_capture("device_state", 30) is True
    assert collector.owns_capture("metrics", 30) is True
    _wait_for(
        lambda: collector.status(30)["channels"]["metrics"]["app_fps_samples"] >= 1,
        message="metrics app fps sample",
    )

    collector.shutdown(30, "device-1")
    assert collector.active(30) is False
    assert collector.owns_capture("logcat", 30) is False
    assert collector.owns_capture("network", 30) is False
    assert collector.owns_capture("device_state", 30) is False
    assert collector.owns_capture("metrics", 30) is False

    artifacts = {row.kind: row for row in _all_artifacts(30)}
    assert set(artifacts) == {"logcat", "network", "device_state", "metrics"}
    assert Path(artifacts["logcat"].path).read_text(encoding="utf-8").splitlines() == [
        "line-1",
        "line-2",
    ]
    assert Path(artifacts["network"].path).exists()
    state_lines = [
        json.loads(line)
        for line in Path(artifacts["device_state"].path).read_text(encoding="utf-8").splitlines()
    ]
    assert [line["trigger"] for line in state_lines] == ["start", "end"]
    assert all("fps" not in line["app"] for line in state_lines)
    metric_lines = [
        json.loads(line)
        for line in Path(artifacts["metrics"].path).read_text(encoding="utf-8").splitlines()
    ]
    assert {line["metric"] for line in metric_lines} >= {"app_fps", "mirror_fps"}
    app_points = [line for line in metric_lines if line["metric"] == "app_fps"]
    assert app_points and app_points[0]["value"] is not None
    assert app_points[0]["dims"]["package"] == "com.example.app"
    mirror_points = [line for line in metric_lines if line["metric"] == "mirror_fps"]
    assert mirror_points and mirror_points[0]["reason"] == "no_session"
    log_index = artifacts["logcat"].meta["index_path"]
    assert Path(log_index).exists()
    index_lines = [
        json.loads(line) for line in Path(log_index).read_text(encoding="utf-8").splitlines()
    ]
    assert [row["line"] for row in index_lines] == [0, 1]
    assert index_lines[0]["offset"] == 0

    event = _summary_events(30)[0]
    payload = event.payload or {}
    assert payload["errors"] == []
    channels = payload["channels"]
    assert channels["logcat"]["started"] is True
    assert channels["logcat"]["artifact_id"] == artifacts["logcat"].id
    assert channels["logcat"]["lines"] == 2
    assert channels["logcat"]["path"] == artifacts["logcat"].path
    assert channels["logcat"]["size"] == artifacts["logcat"].size
    assert channels["logcat"]["started_at"]
    assert channels["logcat"]["ended_at"]
    assert channels["network"]["started"] is True
    assert channels["network"]["artifact_id"] == artifacts["network"].id
    assert channels["network"]["record_count"] == 0
    assert channels["network"]["domain_count"] == 0
    assert channels["network"]["path"] == artifacts["network"].path
    assert channels["device_state"]["started"] is True
    assert channels["device_state"]["artifact_id"] == artifacts["device_state"].id
    assert channels["device_state"]["samples"] == 2
    assert channels["device_state"]["path"] == artifacts["device_state"].path
    assert channels["device_state"]["size"] == artifacts["device_state"].size
    assert channels["metrics"]["started"] is True
    assert channels["metrics"]["artifact_id"] == artifacts["metrics"].id
    assert channels["metrics"]["samples"] >= 2
    assert channels["metrics"]["app_fps_samples"] >= 1
    assert channels["metrics"]["mirror_fps_samples"] >= 1
    assert channels["metrics"]["path"] == artifacts["metrics"].path

    final_state = collector.status(30)
    assert final_state["active"] is False
    assert final_state["serial"] == "device-1"
    assert all(ch["enabled"] and ch["requested"] for ch in final_state["channels"].values())
    assert final_state["channels"]["logcat"]["lines"] == 2
    assert final_state["channels"]["logcat"]["path"] == artifacts["logcat"].path
    assert final_state["channels"]["network"]["record_count"] == 0
    assert final_state["channels"]["device_state"]["samples"] == 2
    assert final_state["channels"]["device_state"]["path"] == artifacts["device_state"].path
    assert final_state["channels"]["metrics"]["samples"] >= 2
    assert final_state["channels"]["metrics"]["path"] == artifacts["metrics"].path

    # 模拟进程重启（清空内存摘要）：从 DB Artifact 行还原
    collector.reset_for_tests()
    restored = collector.status(30)
    assert restored["serial"] == "device-1"
    assert restored["channels"]["logcat"]["lines"] == 2
    assert restored["channels"]["logcat"]["path"] == artifacts["logcat"].path
    assert restored["channels"]["network"]["requested"] is True
    assert restored["channels"]["device_state"]["samples"] == 2
    assert restored["channels"]["device_state"]["artifact_id"] == artifacts["device_state"].id
    assert restored["channels"]["metrics"]["samples"] >= 2
    assert restored["channels"]["metrics"]["artifact_id"] == artifacts["metrics"].id


def test_reset_for_tests_keeps_manual_capture(cap_env, monkeypatch) -> None:
    process = _FakeLogcatProcess(["manual-line"])
    monkeypatch.setattr(logcat, "_spawn_logcat", lambda serial: process)
    capture = logcat.start_capture("manual-serial")
    try:
        assert logcat.active_capture("manual-serial") is capture
        collector.reset_for_tests()
        # 不误删/不停真实手动采集
        assert logcat.active_capture("manual-serial") is capture
        assert capture.running is True
        assert collector.active(1) is False
        assert collector.status(1)["serial"] == ""
    finally:
        logcat.stop_capture("manual-serial")
