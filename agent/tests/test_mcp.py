from __future__ import annotations

import base64
import json
import os
import sys
from pathlib import Path

from mcp.client.session import ClientSession
from mcp.client.stdio import StdioServerParameters, stdio_client

from tests.fake_backend import FakeBackend

AGENT_ROOT = Path(__file__).resolve().parents[1]

VALID_SCRIPT = {
    "schema_version": 1,
    "name": "MCP 脚本",
    "notes": "",
    "variables": {"account": "demo"},
    "required_variables": [],
    "settings": {"default_timeout_ms": 8000},
    "defaults": {"retry": None},
    "steps": [{"id": "s1", "name": "点击", "type": "click", "params": {"target": {"by": "text", "value": "开始"}}}],
}

EXPECTED_TOOLS = {
    "autotest_status",
    "device_list",
    "mirror_start",
    "mirror_status",
    "mirror_stop",
    "screen_capture",
    "ui_inspect",
    "script_guide",
    "script_list",
    "script_get",
    "script_validate",
    "script_create",
    "script_update",
    "run_start",
    "run_wait",
    "run_get",
    "run_list",
    "run_stop",
}
READ_ONLY_TOOLS = {
    "autotest_status",
    "device_list",
    "mirror_status",
    "screen_capture",
    "ui_inspect",
    "script_guide",
    "script_list",
    "script_get",
    "script_validate",
    "run_wait",
    "run_get",
    "run_list",
}
SIDE_EFFECT_TOOLS = EXPECTED_TOOLS - READ_ONLY_TOOLS


def server_params(url: str) -> StdioServerParameters:
    env = dict(os.environ)
    env["AUTOTEST_URL"] = url
    return StdioServerParameters(
        command=sys.executable,
        args=["-m", "autotest_agent", "mcp"],
        env=env,
        cwd=str(AGENT_ROOT),
    )


async def call(session: ClientSession, name: str, arguments: dict | None = None):
    result = await session.call_tool(name, arguments or {})
    return result


def parse_text(result) -> dict:
    assert result.content, "tool result has no content"
    assert result.content[0].type == "text"
    return json.loads(result.content[0].text)


async def test_mcp_tools_annotations_image_and_full_flow(fake_backend: FakeBackend) -> None:
    async with stdio_client(server_params(fake_backend.url)) as (read, write):
        async with ClientSession(read, write) as session:
            await session.initialize()
            listed = await session.list_tools()
            tools = {tool.name: tool for tool in listed.tools}
            assert set(tools) == EXPECTED_TOOLS
            for name in READ_ONLY_TOOLS:
                assert tools[name].annotations is not None
                assert tools[name].annotations.read_only_hint is True, name
            for name in SIDE_EFFECT_TOOLS:
                assert tools[name].annotations is not None
                assert tools[name].annotations.read_only_hint is False, name

            status = parse_text(await call(session, "autotest_status"))
            assert status["ok"] is True
            assert status["data"]["devices"]["state"] == "ok"

            devices = parse_text(await call(session, "device_list"))
            assert devices["data"]["items"][0]["serial"] == "fake-1"

            shot = await call(session, "screen_capture", {"serial": "fake-1"})
            assert shot.is_error is False
            image_blocks = [block for block in shot.content if block.type == "image"]
            assert len(image_blocks) == 1
            assert image_blocks[0].mime_type == "image/png"
            assert base64.b64decode(image_blocks[0].data).startswith(b"\x89PNG")

            inspected = parse_text(await call(session, "ui_inspect", {"serial": "fake-1"}))
            assert inspected["ok"] is True
            assert inspected["data"]["foreground"]["package"] == "com.example.game"
            assert inspected["data"]["untrusted_data"] is True

            mirror1 = parse_text(await call(session, "mirror_start", {"serial": "fake-1"}))
            assert mirror1["data"]["already_running"] is False
            mirror2 = parse_text(await call(session, "mirror_start", {"serial": "fake-1"}))
            assert mirror2["data"]["already_running"] is True
            assert fake_backend.mirror_start_calls == 1
            stopped_mirror = parse_text(await call(session, "mirror_stop", {"serial": "fake-1"}))
            assert stopped_mirror["data"]["active"] is False

            guide = parse_text(await call(session, "script_guide", {"node_type": "click"}))
            assert guide["ok"] is True
            assert guide["data"]["node_type"] == "click"
            assert "target" in guide["data"]["node"]["params"]

            invalid = parse_text(
                await call(
                    session,
                    "script_validate",
                    {"data": {**VALID_SCRIPT, "steps": []}},
                )
            )
            assert invalid["ok"] is True
            assert invalid["data"]["valid"] is False
            assert fake_backend.scripts == {}

            created = parse_text(
                await call(
                    session,
                    "script_create",
                    {"name": "MCP 脚本", "data": VALID_SCRIPT},
                )
            )
            assert created["ok"] is True
            script_id = created["data"]["id"]
            version1 = created["data"]["updated_at"]

            fetched = parse_text(await call(session, "script_get", {"script_id": script_id}))
            assert fetched["data"]["updated_at"] == version1

            updated = parse_text(
                await call(
                    session,
                    "script_update",
                    {
                        "script_id": script_id,
                        "expected_updated_at": version1,
                        "data": {**VALID_SCRIPT, "notes": "已更新"},
                    },
                )
            )
            assert updated["ok"] is True
            version2 = updated["data"]["updated_at"]
            assert version2 > version1

            conflict = await call(
                session,
                "script_update",
                {
                    "script_id": script_id,
                    "expected_updated_at": version1,
                    "data": {**VALID_SCRIPT, "notes": "覆盖"},
                },
            )
            assert conflict.is_error is True
            conflict_body = parse_text(conflict)
            assert conflict_body["ok"] is False
            assert conflict_body["error"]["code"] == "CONFLICT"
            assert conflict_body["error"]["details"]["current_updated_at"] == version2
            after_conflict = parse_text(await call(session, "script_get", {"script_id": script_id}))
            assert after_conflict["data"]["data"]["notes"] == "已更新"

            # 冲突后按当前版本重读合并再更新。
            merged = parse_text(
                await call(
                    session,
                    "script_update",
                    {
                        "script_id": script_id,
                        "expected_updated_at": version2,
                        "data": {**VALID_SCRIPT, "notes": "已更新-合并"},
                    },
                )
            )
            assert merged["ok"] is True

            started = parse_text(
                await call(
                    session,
                    "run_start",
                    {"script_id": script_id, "serial": "fake-1", "variables": {"account": "alice"}},
                )
            )
            assert started["ok"] is True
            run_id = started["data"]["run_id"]
            assert "TOP-SECRET" not in json.dumps(started)

            waited = parse_text(await call(session, "run_wait", {"run_id": run_id}))
            assert waited["ok"] is True
            assert waited["data"]["still_running"] is False

            detail = parse_text(await call(session, "run_get", {"run_id": run_id}))
            assert detail["ok"] is True
            assert detail["data"]["steps_total"] == 1
            assert detail["data"]["artifacts"][0]["url"] == "/artifacts/run-1/s1-fail.png"
            assert "path" not in detail["data"]["artifacts"][0]
            assert "TOP-SECRET" not in json.dumps(detail)

            runs = parse_text(await call(session, "run_list", {}))
            assert runs["data"]["total"] == 1

            # 设备被占用 / 不存在时返回明确错误，不误报成功。
            fake_backend.devices["fake-1"]["busy"] = True
            fake_backend.devices["fake-1"]["busy_reason"] = "running #1"
            busy = await call(
                session,
                "run_start",
                {"script_id": script_id, "serial": "fake-1"},
            )
            assert busy.is_error is True
            busy_body = parse_text(busy)
            assert busy_body["error"]["code"] == "DEVICE_BUSY"
            assert busy_body["error"]["details"]["busy_reason"] == "running #1"

            missing = await call(
                session,
                "run_start",
                {"script_id": script_id, "serial": "missing-device"},
            )
            assert missing.is_error is True
            assert parse_text(missing)["error"]["code"] == "DEVICE_UNAVAILABLE"


async def test_mcp_backend_unreachable_returns_clear_error() -> None:
    async with stdio_client(server_params("http://127.0.0.1:1")) as (read, write):
        async with ClientSession(read, write) as session:
            await session.initialize()
            result = await call(session, "autotest_status")
            assert result.is_error is True
            body = parse_text(result)
            assert body["ok"] is False
            assert body["error"]["code"] == "BACKEND_UNREACHABLE"
            assert "不可达" in body["error"]["message"]
