from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
from collections.abc import Iterator
from pathlib import Path

import pytest

from tests.fake_backend import FakeBackend


@pytest.fixture()
def workdir() -> Iterator[Path]:
    with tempfile.TemporaryDirectory() as directory:
        yield Path(directory)

VALID_SCRIPT = {
    "schema_version": 1,
    "name": "CLI 脚本",
    "notes": "",
    "variables": {"account": "demo"},
    "required_variables": [],
    "settings": {"default_timeout_ms": 8000},
    "defaults": {"retry": None},
    "steps": [{"id": "s1", "name": "点击", "type": "click", "params": {"target": {"by": "text", "value": "开始"}}}],
}


def run_cli(
    args: list[str],
    *,
    url: str | None = None,
    stdin: str | None = None,
) -> subprocess.CompletedProcess[str]:
    env = dict(os.environ)
    if url is not None:
        env["AUTOTEST_URL"] = url
    else:
        env.pop("AUTOTEST_URL", None)
    return subprocess.run(
        [sys.executable, "-m", "autotest_agent", *args],
        input=stdin,
        text=True,
        capture_output=True,
        env=env,
        timeout=30,
        check=False,
    )


def parse_json(proc: subprocess.CompletedProcess[str]) -> dict:
    return json.loads(proc.stdout)


def test_cli_status_text_and_json(fake_backend: FakeBackend) -> None:
    text_proc = run_cli(["status"], url=fake_backend.url)
    assert text_proc.returncode == 0, text_proc.stderr
    assert "AutoTest 后端" in text_proc.stdout
    assert "设备" in text_proc.stdout

    json_proc = run_cli(["status", "--json"], url=fake_backend.url)
    assert json_proc.returncode == 0, json_proc.stderr
    body = parse_json(json_proc)
    assert body["ok"] is True
    assert body["data"]["backend"]["reachable"] is True
    assert body["data"]["devices"]["state"] == "ok"


def test_cli_usage_error_exit_2_and_json_envelope() -> None:
    proc = run_cli(["device", "list", "--nope", "--json"])
    assert proc.returncode == 2
    body = parse_json(proc)
    assert body["ok"] is False
    assert body["error"]["code"] == "USAGE_ERROR"
    assert body["error"]["details"] == {}


def test_cli_rejects_non_loopback_and_unreachable_exit_3(fake_backend: FakeBackend) -> None:
    proc = run_cli(["status", "--json"], url="http://192.168.1.20:8787")
    assert proc.returncode == 3
    assert parse_json(proc)["error"]["code"] == "BACKEND_UNREACHABLE"

    proc = run_cli(["status", "--json"], url="http://127.0.0.1:1")
    assert proc.returncode == 3
    assert parse_json(proc)["error"]["code"] == "BACKEND_UNREACHABLE"


def test_cli_script_validate_create_update_conflict(fake_backend: FakeBackend, workdir: Path) -> None:
    valid_file = workdir / "script.json"
    valid_file.write_text(json.dumps(VALID_SCRIPT, ensure_ascii=False), encoding="utf-8")
    invalid_file = workdir / "bad.json"
    invalid_file.write_text(json.dumps({**VALID_SCRIPT, "steps": []}), encoding="utf-8")

    # 校验不写入；valid=false 属于校验结果（退出码 0，JSON 信封 ok=true）。
    validate_proc = run_cli(["script", "validate", "--file", str(invalid_file), "--json"], url=fake_backend.url)
    assert validate_proc.returncode == 0, validate_proc.stderr
    assert parse_json(validate_proc)["data"]["valid"] is False
    assert fake_backend.scripts == {}

    create_proc = run_cli(
        ["script", "create", "--file", str(valid_file), "--json"],
        url=fake_backend.url,
    )
    assert create_proc.returncode == 0, create_proc.stderr
    created = parse_json(create_proc)["data"]
    script_id = created["id"]
    assert created["updated_at"]

    updated_file = workdir / "updated.json"
    updated_file.write_text(json.dumps({**VALID_SCRIPT, "notes": "更新"}, ensure_ascii=False), encoding="utf-8")
    update_proc = run_cli(
        [
            "script",
            "update",
            script_id,
            "--file",
            str(updated_file),
            "--expected-updated-at",
            created["updated_at"],
            "--json",
        ],
        url=fake_backend.url,
    )
    assert update_proc.returncode == 0, update_proc.stderr
    updated = parse_json(update_proc)["data"]
    assert updated["data"]["notes"] == "更新"

    stale_proc = run_cli(
        [
            "script",
            "update",
            script_id,
            "--file",
            str(updated_file),
            "--expected-updated-at",
            created["updated_at"],
            "--json",
        ],
        url=fake_backend.url,
    )
    assert stale_proc.returncode == 1
    stale_body = parse_json(stale_proc)
    assert stale_body["ok"] is False
    assert stale_body["error"]["code"] == "CONFLICT"
    assert stale_body["error"]["details"]["current_updated_at"] == updated["updated_at"]
    puts = [item for item in fake_backend.requests if item == ("PUT", f"/api/scripts/{script_id}")]
    assert len(puts) == 2  # 成功一次 + 冲突一次；没有自动重试

    missing_flag = run_cli(
        ["script", "update", script_id, "--file", str(updated_file), "--json"],
        url=fake_backend.url,
    )
    assert missing_flag.returncode == 2
    assert parse_json(missing_flag)["error"]["code"] == "USAGE_ERROR"
    puts_after = [item for item in fake_backend.requests if item == ("PUT", f"/api/scripts/{script_id}")]
    assert len(puts_after) == 2


def test_cli_run_flow_and_screenshot(fake_backend: FakeBackend, workdir: Path) -> None:
    script_file = workdir / "script.json"
    script_file.write_text(json.dumps(VALID_SCRIPT, ensure_ascii=False), encoding="utf-8")
    created = parse_json(
        run_cli(["script", "create", "--file", str(script_file), "--json"], url=fake_backend.url)
    )["data"]
    script_id = created["id"]

    start_proc = run_cli(
        [
            "run",
            "start",
            "--script",
            script_id,
            "--serial",
            "fake-1",
            "--var",
            "account=alice",
            "--json",
        ],
        url=fake_backend.url,
    )
    assert start_proc.returncode == 0, start_proc.stderr
    started = parse_json(start_proc)["data"]
    run_id = started["run_id"]
    assert started["status"] == "succeeded"
    assert "TOP-SECRET" not in json.dumps(started)

    wait_proc = run_cli(["run", "wait", str(run_id), "--json"], url=fake_backend.url)
    assert wait_proc.returncode == 0, wait_proc.stderr
    assert parse_json(wait_proc)["data"]["still_running"] is False

    show_proc = run_cli(["run", "show", str(run_id), "--json"], url=fake_backend.url)
    assert show_proc.returncode == 0, show_proc.stderr
    detail = parse_json(show_proc)["data"]
    assert detail["steps_total"] == 1
    assert "TOP-SECRET" not in json.dumps(detail)
    assert "path" not in detail["artifacts"][0]

    list_proc = run_cli(["run", "list", "--json"], url=fake_backend.url)
    assert list_proc.returncode == 0, list_proc.stderr
    assert parse_json(list_proc)["data"]["total"] == 1

    shot_path = workdir / "shot.png"
    shot_proc = run_cli(
        ["device", "screenshot", "--serial", "fake-1", "-o", str(shot_path)],
        url=fake_backend.url,
    )
    assert shot_proc.returncode == 0, shot_proc.stderr
    assert shot_path.read_bytes().startswith(b"\x89PNG")
    assert "已保存截图" in shot_proc.stdout

    # 文本模式 run start --wait 也能完成（终态立即返回）。
    text_proc = run_cli(
        ["run", "start", "--script", script_id, "--serial", "fake-1", "--wait"],
        url=fake_backend.url,
    )
    assert text_proc.returncode == 0, text_proc.stderr
    assert "运行 #" in text_proc.stdout


def test_cli_script_create_from_stdin(fake_backend: FakeBackend) -> None:
    proc = run_cli(
        ["script", "create", "--file", "-", "--json"],
        url=fake_backend.url,
        stdin=json.dumps(VALID_SCRIPT, ensure_ascii=False),
    )
    assert proc.returncode == 0, proc.stderr
    assert parse_json(proc)["data"]["name"] == "CLI 脚本"


def test_cli_device_list_inspect_and_mirror_text(fake_backend: FakeBackend) -> None:
    proc = run_cli(["device", "list"], url=fake_backend.url)
    assert proc.returncode == 0
    assert "fake-1" in proc.stdout

    inspect_proc = run_cli(["device", "inspect", "--serial", "fake-1"], url=fake_backend.url)
    assert inspect_proc.returncode == 0, inspect_proc.stderr
    assert "前台应用" in inspect_proc.stdout
    assert "开始游戏" in inspect_proc.stdout

    start = run_cli(["mirror", "start", "--serial", "fake-1"], url=fake_backend.url)
    assert start.returncode == 0, start.stderr
    assert "控制台" in start.stdout
    second = run_cli(["mirror", "start", "--serial", "fake-1", "--json"], url=fake_backend.url)
    assert parse_json(second)["data"]["already_running"] is True
    stop = run_cli(["mirror", "stop", "--serial", "fake-1"], url=fake_backend.url)
    assert stop.returncode == 0
