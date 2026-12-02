"""v0.2.8 反馈回归：partial 状态、节点地址、截图产物、失败证据去重。"""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest

from app.capture import logcat, network
from app.db import session_scope
from app.models import Artifact
from app.runner import engine, executors
from app.runner.context import StepTimeout
from tests.test_runner_kits import (
    click_step,
    get_artifacts,
    get_steps,
    insert_run,
    install_selectors,
    make_ctx,
    make_script,
    make_step,
    parsed_step,
    run_script,
    wait_run,
)
from tests.test_runner_kits import runner_env as runner_env


def test_on_fail_continue_marks_run_partial(runner_env, monkeypatch):
    stub = install_selectors(monkeypatch)
    stub.resolve_errors = [executors.TargetNotFound("first"), None]
    script = make_script(
        [click_step("s1", on_fail={"action": "continue"}), click_step("s2")]
    )

    run_id, run = run_script(script)

    assert run["status"] == "partial"
    assert run["summary"]["failed_steps"] == 1
    assert run["summary"]["handled_failed_steps"] == 1
    assert run["summary"]["unhandled_failed_steps"] == 0
    assert run["error"]["handled"] is True
    assert run["error"]["handled_by"] == "continue"
    steps = {step["step_id"]: step for step in get_steps(run_id)}
    assert steps["s1"]["status"] == "failed"
    assert steps["s1"]["error"]["handled"] is True
    assert steps["s2"]["status"] == "passed"


def test_screenshot_artifact_named_with_address_and_linked(runner_env, monkeypatch):
    install_selectors(monkeypatch)
    script = make_script([make_step("s1", "screenshot", {"name": "区服信息"})])

    run_id, run = run_script(script)

    assert run["status"] == "succeeded"
    step = get_steps(run_id)[0]
    screenshots = [item for item in get_artifacts(run_id) if item.kind == "screenshot"]
    assert len(screenshots) == 1
    artifact = screenshots[0]
    assert artifact.name == "1_s1_区服信息"
    assert "区服信息" in Path(artifact.path).name
    assert artifact.step_result_id == step["id"]
    assert step["output"]["node_address"] == "1"


def test_screenshot_inherited_timeout_uses_floor(runner_env):
    script = make_script([make_step("s1", "screenshot", {})])
    ctx = make_ctx(runner_env, script)
    assert engine._step_timeout(ctx, parsed_step(script)) >= 60_000

    explicit = make_script([make_step("s1", "screenshot", {}, timeout_ms=8000)])
    explicit_ctx = make_ctx(runner_env, explicit)
    assert engine._step_timeout(explicit_ctx, parsed_step(explicit)) == 8000


def test_cancelled_screenshot_is_discarded_but_forced_failure_shot_works(runner_env):
    script = make_script([make_step("s1", "screenshot", {})])
    run_id = insert_run(script)
    ctx = make_ctx(runner_env, script, run_id=run_id)
    ctx.current_node_address = "1"
    ctx.current_step_id = "s1"
    ctx.begin_step(100)
    ctx.cancel_step()

    with pytest.raises(StepTimeout):
        ctx.save_screenshot("late")
    with session_scope() as db:
        assert list(db.query(Artifact)) == []

    info = ctx.save_screenshot("s1-fail", force=True)
    assert info["artifact_id"]
    with session_scope() as db:
        artifacts = list(db.query(Artifact))
    assert len(artifacts) == 1
    assert artifacts[0].name == "1_s1-fail"


def _failing_assert_script():
    return make_script(
        [
            make_step(
                "a1",
                "assert",
                {"kind": "exists", "target": {"by": "text", "value": "登录"}},
            )
        ]
    )


def test_run_owned_capture_skips_duplicate_node_evidence(runner_env, monkeypatch):
    stub = install_selectors(monkeypatch)
    stub.check_result = False
    script = _failing_assert_script()
    run_id = insert_run(script)
    fake = SimpleNamespace(started_by_run=True, run_id=run_id)
    monkeypatch.setattr(logcat, "active_capture", lambda serial: fake)
    monkeypatch.setattr(network, "active_capture", lambda serial: fake)
    monkeypatch.setattr(logcat, "recent", lambda *args, **kwargs: ["failure-line"])
    monkeypatch.setattr(
        network,
        "recent_records",
        lambda *args, **kwargs: [{"ts": "2026-01-01T00:00:00.000+00:00", "host": "api.example.com"}],
    )

    engine.start_run(run_id)
    run = wait_run(run_id)

    assert run["status"] == "failed"
    evidence = [
        artifact
        for artifact in get_artifacts(run_id)
        if artifact.kind in {"logcat", "network"}
    ]
    assert evidence == []


def test_manual_capture_keeps_derived_node_evidence(runner_env, monkeypatch):
    stub = install_selectors(monkeypatch)
    stub.check_result = False
    script = _failing_assert_script()
    fake = SimpleNamespace(started_by_run=False, run_id=None)
    monkeypatch.setattr(logcat, "active_capture", lambda serial: fake)
    monkeypatch.setattr(network, "active_capture", lambda serial: fake)
    monkeypatch.setattr(logcat, "recent", lambda *args, **kwargs: ["failure-line"])
    monkeypatch.setattr(
        network,
        "recent_records",
        lambda *args, **kwargs: [{"ts": "2026-01-01T00:00:00.000+00:00", "host": "api.example.com"}],
    )

    run_id, run = run_script(script)

    assert run["status"] == "failed"
    evidence = [
        artifact
        for artifact in get_artifacts(run_id)
        if artifact.kind in {"logcat", "network"}
    ]
    assert {artifact.kind for artifact in evidence} == {"logcat", "network"}
    step = get_steps(run_id)[0]
    assert all(artifact.step_result_id == step["id"] for artifact in evidence)
    assert all(artifact.meta["derived"] is True for artifact in evidence)
    assert all(artifact.meta["node_address"] == "1" for artifact in evidence)
    assert {artifact.name for artifact in evidence} == {
        "1_a1-fail-logcat",
        "1_a1-fail-domains",
    }
