from __future__ import annotations

import json

import httpx
import pytest

from autotest_agent.client import AutoTestClient
from autotest_agent.errors import BACKEND_UNREACHABLE, RESULT_UNKNOWN, AgentError
from autotest_agent.ops import AutoTestOps
from autotest_agent.shaping import MAX_OUTPUT_CHARS, MAX_UI_TEXT_CHARS
from tests.fake_backend import FakeBackend

VALID_SCRIPT = {
    "schema_version": 1,
    "name": "外部 AI 脚本",
    "notes": "",
    "variables": {"account": "demo"},
    "required_variables": [],
    "settings": {"default_timeout_ms": 8000},
    "defaults": {"retry": None},
    "steps": [{"id": "s1", "name": "点击", "type": "click", "params": {"target": {"by": "text", "value": "开始"}}}],
}


def make_ops(backend: FakeBackend) -> tuple[AutoTestClient, AutoTestOps]:
    client = AutoTestClient(backend.url)
    return client, AutoTestOps(client)


def test_status_distinguishes_no_devices_and_unavailable(fake_backend: FakeBackend) -> None:
    client, ops = make_ops(fake_backend)
    with client:
        status = ops.status()
        assert status["backend"]["reachable"] is True
        assert status["devices"]["state"] == "ok"
        assert status["devices"]["online"] == 1

        saved = fake_backend.devices.pop("fake-1")
        assert ops.status()["devices"]["state"] == "no_devices"

        saved["state"] = "offline"
        fake_backend.devices["fake-1"] = saved
        status = ops.status()
        assert status["devices"]["state"] == "devices_unavailable"
        assert status["devices"]["online"] == 0


def test_mirror_start_is_idempotent_and_stop_is_repeatable(fake_backend: FakeBackend) -> None:
    client, ops = make_ops(fake_backend)
    with client:
        first = ops.mirror_start("fake-1")
        assert first["active"] is True
        assert first["already_running"] is False
        assert first["console_url"].endswith("/console")
        assert fake_backend.mirror_start_calls == 1

        second = ops.mirror_start("fake-1")
        assert second["already_running"] is True
        assert fake_backend.mirror_start_calls == 1

        status = ops.mirror_status("fake-1")
        assert status["active"] is True and status["already_running"] is True

        assert ops.mirror_stop("fake-1")["active"] is False
        assert ops.mirror_stop("fake-1")["active"] is False
        assert ops.mirror_status("fake-1")["active"] is False


def test_screen_capture_and_ui_inspect_are_bounded(fake_backend: FakeBackend) -> None:
    client, ops = make_ops(fake_backend)
    with client:
        png = ops.screen_capture("fake-1")
        assert png.startswith(b"\x89PNG\r\n\x1a\n")

        inspected = ops.ui_inspect("fake-1")
        assert inspected["foreground"] == {"package": "com.example.game", "activity": ".MainActivity"}
        assert inspected["untrusted_data"] is True
        assert inspected["returned"] == 2
        assert inspected["truncated"] is False
        long_node = next(node for node in inspected["nodes"] if node["content_desc"] == "说明")
        assert long_node["text_truncated"] is True
        assert len(long_node["text"]) < MAX_UI_TEXT_CHARS + 60

        limited = ops.ui_inspect("fake-1", limit=1)
        assert limited["returned"] == 1
        assert limited["truncated"] is True


def test_script_validate_does_not_write_and_create_update_flow(fake_backend: FakeBackend) -> None:
    client, ops = make_ops(fake_backend)
    with client:
        invalid = ops.script_validate({"schema_version": 1, "name": "bad", "steps": []})
        assert invalid["valid"] is False
        assert fake_backend.scripts == {}

        valid = ops.script_validate(VALID_SCRIPT)
        assert valid["valid"] is True
        assert fake_backend.scripts == {}

        created = ops.script_create("外部 AI 脚本", VALID_SCRIPT)
        script_id = created["id"]
        assert created["updated_at"]
        assert len(fake_backend.scripts) == 1

        with pytest.raises(AgentError) as exc:
            ops.script_update(
                script_id,
                "stale-version",
                data={**VALID_SCRIPT, "notes": "覆盖"},
            )
        assert exc.value.code == "CONFLICT"
        assert exc.value.exit_code == 1
        assert exc.value.details["reason"] == "updated_at_mismatch"
        assert exc.value.details["current_updated_at"] == created["updated_at"]
        # 冲突不自动重试：只发一次 PUT，内容没有被覆盖。
        puts = [item for item in fake_backend.requests if item == ("PUT", f"/api/scripts/{script_id}")]
        assert len(puts) == 1
        assert ops.script_get(script_id)["data"]["notes"] == ""

        updated = ops.script_update(
            script_id,
            created["updated_at"],
            data={**VALID_SCRIPT, "notes": "已修正"},
        )
        assert updated["data"]["notes"] == "已修正"
        assert updated["updated_at"] > created["updated_at"]

        listed = ops.script_list()
        assert listed["total"] == 1
        assert listed["items"][0]["id"] == script_id
        assert "data" not in listed["items"][0]


def test_script_update_requires_expected_version(fake_backend: FakeBackend) -> None:
    client, ops = make_ops(fake_backend)
    with client:
        with pytest.raises(AgentError) as exc:
            ops.script_update("s1", "", data=VALID_SCRIPT)
    assert exc.value.code == "USAGE_ERROR"
    assert exc.value.exit_code == 2
    assert fake_backend.requests == []


def test_run_start_requires_explicit_online_idle_device(fake_backend: FakeBackend) -> None:
    client, ops = make_ops(fake_backend)
    fake_backend.scripts["s0001"] = {
        "id": "s0001",
        "name": "脚本",
        "notes": "",
        "source": "manual",
        "updated_at": "2026-12-18T00:00:00.000+00:00",
        "data": VALID_SCRIPT,
        "step_count": 1,
    }
    with client:
        for bad_serial in ("", "auto"):
            with pytest.raises(AgentError) as exc:
                ops.run_start("s0001", bad_serial)
            assert exc.value.code == "USAGE_ERROR"
            assert exc.value.exit_code == 2
        assert not any(path == "/api/runs" for _, path in fake_backend.requests)

        with pytest.raises(AgentError) as exc:
            ops.run_start("s0001", "missing-device")
        assert exc.value.code == "DEVICE_UNAVAILABLE"
        assert exc.value.exit_code == 1
        assert not any(path == "/api/runs" for _, path in fake_backend.requests)

        fake_backend.devices["fake-1"]["busy"] = True
        fake_backend.devices["fake-1"]["busy_reason"] = "running #3"
        with pytest.raises(AgentError) as exc:
            ops.run_start("s0001", "fake-1")
        assert exc.value.code == "DEVICE_BUSY"
        assert exc.value.details["busy_reason"] == "running #3"
        assert not any(path == "/api/runs" for _, path in fake_backend.requests)

        fake_backend.devices["fake-1"]["busy"] = False
        started = ops.run_start("s0001", "fake-1", {"account": "alice"})
        assert started["run_id"] == 1
        assert started["status"] == "succeeded"
        serialized = json.dumps(started)
        assert "TOP-SECRET" not in serialized
        assert "variables" not in started
        assert started["console_url"].endswith("/runs/1")


def test_run_get_redacts_variables_and_paginates_truncates(fake_backend: FakeBackend) -> None:
    client, ops = make_ops(fake_backend)
    fake_backend.scripts["s0001"] = {
        "id": "s0001",
        "name": "脚本",
        "notes": "",
        "source": "manual",
        "updated_at": "2026-12-18T00:00:00.000+00:00",
        "data": VALID_SCRIPT,
        "step_count": 1,
    }
    with client:
        ops.run_start("s0001", "fake-1", {"account": "alice"})
        fake_backend.runs[1]["steps"] = [
            {
                "id": index,
                "step_id": f"s{index}",
                "step_name": "步骤",
                "status": "passed",
                "output": {"stdout": "x" * (MAX_OUTPUT_CHARS + 10)},
            }
            for index in range(1, 4)
        ]
        detail = ops.run_get(1, step_limit=2, step_offset=0)
        assert detail["steps_total"] == 3
        assert len(detail["steps"]) == 2
        assert detail["steps_has_more"] is True
        assert detail["steps"][0]["output_truncated"] is True
        assert "[truncated" in detail["steps"][0]["output"]["stdout"]
        assert detail["artifacts"][0]["url"] == "/artifacts/run-1/s1-fail.png"
        assert "path" not in detail["artifacts"][0]
        serialized = json.dumps(detail)
        assert "TOP-SECRET" not in serialized
        assert "/secret/local/path" not in serialized
        assert "variables" not in detail


def test_run_wait_returns_running_without_error_and_stop_bounded(fake_backend: FakeBackend) -> None:
    client, ops = make_ops(fake_backend)
    fake_backend.scripts["s0001"] = {
        "id": "s0001",
        "name": "脚本",
        "notes": "",
        "source": "manual",
        "updated_at": "2026-12-18T00:00:00.000+00:00",
        "data": VALID_SCRIPT,
        "step_count": 1,
    }
    with client:
        running_id = fake_backend.add_running_run()
        waited = ops.run_wait(running_id, timeout_ms=30, poll_interval_ms=10)
        assert waited["still_running"] is True
        assert waited["wait_timed_out"] is True
        assert waited["status"] == "running"
        assert waited["progress"]["total_steps"] == 2
        assert "TOP-SECRET" not in json.dumps(waited)

        stopped = ops.run_stop(running_id, wait=True)
        assert stopped["status"] == "stopped"
        assert stopped["still_running"] is False
        assert stopped["stop_requested"] is True

        # 已终态再次 stop：返回当前终态而不是误报错误。
        again = ops.run_stop(running_id)
        assert again["already_terminal"] is True
        assert again["status"] == "stopped"


def test_run_wait_disconnect_is_not_run_failure() -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if request.url.path == "/api/runs/1" and calls == 1:
            return httpx.Response(200, json={"id": 1, "status": "running", "step_index": 1, "total_steps": 3})
        raise httpx.ReadError("connection dropped", request=request)

    with AutoTestClient(transport=httpx.MockTransport(handler)) as client:
        ops = AutoTestOps(client)
        with pytest.raises(AgentError) as exc:
            ops.run_wait(1, timeout_ms=500, poll_interval_ms=10)
    error = exc.value
    assert error.code == BACKEND_UNREACHABLE
    assert error.exit_code == 3
    assert error.details["run_id"] == 1
    assert error.details["last_known_status"] == "running"
    assert "运行" in error.details["hint"]


def test_run_start_timeout_is_result_unknown_not_retried() -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if request.url.path == "/api/devices/fake-1/info":
            return httpx.Response(
                200,
                json={"serial": "fake-1", "state": "device", "busy": False},
            )
        if request.url.path == "/api/runs":
            raise httpx.ReadTimeout("timeout", request=request)
        return httpx.Response(404, json={"error": {"code": "NOT_FOUND", "message": "nope"}})

    with AutoTestClient(transport=httpx.MockTransport(handler)) as client:
        ops = AutoTestOps(client)
        with pytest.raises(AgentError) as exc:
            ops.run_start("s1", "fake-1")
    assert exc.value.code == RESULT_UNKNOWN
    assert exc.value.exit_code == 3
    assert "run list" in exc.value.details["hint"]
    # 只发了一次启动请求，不自动重试。
    assert calls == 2


def test_run_list_default_limit_and_filters(fake_backend: FakeBackend) -> None:
    client, ops = make_ops(fake_backend)
    with client:
        for _ in range(25):
            fake_backend.add_running_run()
        listed = ops.run_list()
        assert listed["limit"] == 20
        assert listed["total"] == 25
        assert len(listed["items"]) == 20
        assert listed["has_more"] is True
        assert all("variables" not in item for item in listed["items"])
        assert "TOP-SECRET" not in json.dumps(listed)

        filtered = ops.run_list(status="running", script_id="s0001")
        assert filtered["total"] == 25
        assert all(item["status"] == "running" for item in filtered["items"])
