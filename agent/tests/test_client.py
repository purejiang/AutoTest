from __future__ import annotations

import json

import httpx
import pytest

from autotest_agent.client import AutoTestClient, resolve_base_url
from autotest_agent.errors import (
    BACKEND_PROTOCOL_ERROR,
    BACKEND_UNREACHABLE,
    RESULT_UNKNOWN,
    AgentError,
)


def test_resolve_base_url_accepts_loopback_only() -> None:
    assert resolve_base_url("http://127.0.0.1:8787") == "http://127.0.0.1:8787"
    assert resolve_base_url("http://localhost:9000/") == "http://localhost:9000"
    assert resolve_base_url("http://[::1]:8787") == "http://[::1]:8787"
    for bad in (
        "http://192.168.1.2:8787",
        "http://0.0.0.0:8787",
        "http://example.com:8787",
        "http://user:pass@127.0.0.1:8787",
        "http://127.0.0.1:8787/api",
        "ftp://127.0.0.1:8787",
    ):
        with pytest.raises(AgentError) as exc:
            resolve_base_url(bad)
        assert exc.value.code == BACKEND_UNREACHABLE
        assert exc.value.exit_code == 3


def test_resolve_base_url_uses_env_default(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("AUTOTEST_URL", raising=False)
    assert resolve_base_url() == "http://127.0.0.1:8787"
    monkeypatch.setenv("AUTOTEST_URL", "http://127.0.0.1:9999")
    assert resolve_base_url() == "http://127.0.0.1:9999"


def test_client_maps_http_error_envelope_and_redacts_variables() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            422,
            json={
                "error": {
                    "code": "VALIDATION_ERROR",
                    "message": "变量错误",
                    "details": {
                        "variables": {"account": "alice", "password": "secret"},
                        "nested": {"effective_variables": {"account": "alice"}},
                        "cycle": ["account"],
                    },
                }
            },
        )

    with AutoTestClient(transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(AgentError) as exc:
            client.post_json("/api/runs", {"script_id": "x", "serial": "fake-1"})
    error = exc.value
    assert error.code == "VALIDATION_ERROR"
    assert error.exit_code == 1
    assert error.http_status == 422
    assert error.details["variables"] == {"account": "[redacted]", "password": "[redacted]"}
    assert error.details["nested"]["effective_variables"] == {"account": "[redacted]"}
    assert "alice" not in json.dumps(error.details)
    assert "secret" not in json.dumps(error.details)


def test_client_rejects_redirects() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(302, headers={"location": "http://evil.example/"})

    with AutoTestClient(transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(AgentError) as exc:
            client.get_json("/api/health")
    assert exc.value.code == BACKEND_PROTOCOL_ERROR
    assert exc.value.exit_code == 3


def test_client_rejects_non_json_error() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(502, text="<html>bad gateway</html>")

    with AutoTestClient(transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(AgentError) as exc:
            client.get_json("/api/health")
    assert exc.value.code == BACKEND_PROTOCOL_ERROR
    assert exc.value.exit_code == 3


def test_client_connect_error_is_unreachable() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    with AutoTestClient(transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(AgentError) as exc:
            client.get_json("/api/health")
    assert exc.value.code == BACKEND_UNREACHABLE
    assert exc.value.exit_code == 3


def test_client_non_idempotent_timeout_is_result_unknown_and_not_retried() -> None:
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(f"{request.method} {request.url.path}")
        raise httpx.ReadTimeout("timed out", request=request)

    with AutoTestClient(transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(AgentError) as exc:
            client.post_json("/api/runs", {"script_id": "x", "serial": "fake-1"})
        assert exc.value.code == RESULT_UNKNOWN
        assert exc.value.exit_code == 3
        assert exc.value.details["hint"]
        assert len(calls) == 1

        # 只读 GET 超时按不可达处理，同样不自动重试。
        calls.clear()
        with pytest.raises(AgentError) as read_exc:
            client.get_json("/api/runs")
        assert read_exc.value.code == BACKEND_UNREACHABLE
        assert len(calls) == 1


def test_client_get_bytes_and_console_url() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/devices/fake-1/screenshot"
        return httpx.Response(200, content=b"\x89PNG\r\n\x1a\nabc", headers={"content-type": "image/png"})

    with AutoTestClient(transport=httpx.MockTransport(handler)) as client:
        assert client.get_bytes("/api/devices/fake-1/screenshot").startswith(b"\x89PNG")
        assert client.console_url() == "http://127.0.0.1:8787/console"
