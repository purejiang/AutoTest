"""运行逐节点截图（settings.screenshot_each_step）：执行完补拍、圈出点击点、挂到节点证据。

默认关闭；打开后每个通过节点都有一张截图 artifact（step_result_id 关联），
output 写 `screenshot_artifact_id`，运行详情「节点证据」里能直接看。
"""

from __future__ import annotations

import io

from PIL import Image

from app import models
from app.db import session_scope
from tests.test_runner_kits import (
    click_step,
    get_artifacts,
    get_steps,
    install_selectors,
    make_script,
    run_script,
)
from tests.test_runner_kits import runner_env as runner_env


def _install_screenshot(env, size=(240, 480), color=(18, 18, 18)) -> None:
    """FakeDriver 默认只返回 1x1 占位图；换成真实 PNG 才能验证标注。"""

    def screenshot() -> bytes:
        buffer = io.BytesIO()
        Image.new("RGB", size, color).save(buffer, format="PNG")
        return buffer.getvalue()

    env.driver.screenshot = screenshot  # type: ignore[method-assign]


def _script(*, each_step: bool, steps=None) -> dict:
    steps = steps or [
        click_step("s1", delay_before_ms=0),
        click_step("s2", delay_before_ms=120),
    ]
    return make_script(
        steps,
        settings={"timeline_mode": "anchored", "screenshot_each_step": each_step},
    )


def test_each_step_screenshot_creates_linked_annotated_artifact(runner_env, monkeypatch) -> None:
    install_selectors(monkeypatch)
    _install_screenshot(runner_env)
    run_id, run = run_script(_script(each_step=True), timeout=10.0)
    assert run["status"] == "succeeded", run.get("error")

    artifacts = [item for item in get_artifacts(run_id) if item.kind == "screenshot"]
    assert len(artifacts) == 2, [item.name for item in artifacts]
    steps = {step["step_id"]: step for step in get_steps(run_id)}
    for artifact, step_id in zip(sorted(artifacts, key=lambda a: a.id), ("s1", "s2"), strict=True):
        assert artifact.step_result_id == steps[step_id]["id"]
        assert steps[step_id]["output"]["screenshot_artifact_id"] == artifact.id
        assert artifact.meta.get("annotated") is True
    # 截图里圈出了点击点（FakeDriver 点击目标 fake tree 的落点 540,710 越界会被 clamp）
    with Image.open(artifacts[0].path) as image:
        image = image.convert("RGB")
        # 至少有一个红色像素（标记在点击点附近；坐标落在图外时也会画在边缘）
        reds = [
            (x, y)
            for y in range(0, image.height, 4)
            for x in range(0, image.width, 4)
            if (lambda p: p[0] > 180 and p[1] < 120 and p[2] < 120)(image.getpixel((x, y)))
        ]
        assert reds, "截图里应该能看到红色标记"


def test_each_step_screenshot_off_by_default(runner_env, monkeypatch) -> None:
    install_selectors(monkeypatch)
    _install_screenshot(runner_env)
    run_id, run = run_script(_script(each_step=False), timeout=10.0)
    assert run["status"] == "succeeded", run.get("error")
    assert [item for item in get_artifacts(run_id) if item.kind == "screenshot"] == []
    for step in get_steps(run_id):
        assert "screenshot_artifact_id" not in (step["output"] or {})


def test_screenshot_node_not_double_captured(runner_env, monkeypatch) -> None:
    """显式 screenshot 节点自己会产图，逐节点截图不再补拍第二张。"""
    install_selectors(monkeypatch)
    _install_screenshot(runner_env)
    steps = [
        click_step("s1"),
        {
            "id": "s2",
            "type": "screenshot",
            "name": "截图",
            "params": {"name": "证据"},
            "enabled": True,
            "when": None,
            "timeout_ms": None,
            "delay_before_ms": 0,
            "delay_after_ms": 0,
            "retry": None,
            "on_fail": None,
            "screenshot_on_fail": False,
            "rerun_safety": "safe",
            "tags": [],
        },
    ]
    run_id, run = run_script(_script(each_step=True, steps=steps), timeout=10.0)
    assert run["status"] == "succeeded", run.get("error")
    artifacts = [item for item in get_artifacts(run_id) if item.kind == "screenshot"]
    # s1 的逐节点截图 + s2 自己的一张
    assert len(artifacts) == 2
    by_step = {step["step_id"]: step["id"] for step in get_steps(run_id)}
    linked = sorted(artifact.step_result_id for artifact in artifacts)
    assert linked == sorted(by_step.values())


def test_failure_screenshot_is_annotated_with_intended_point(runner_env, monkeypatch) -> None:
    """失败现场也圈出「本来要点哪」（目标为 by=point 时）。"""
    install_selectors(monkeypatch)
    _install_screenshot(runner_env)
    step = {
        "id": "s1",
        "type": "click",
        "name": "点一下",
        "enabled": True,
        "when": None,
        "timeout_ms": None,
        "delay_before_ms": 0,
        "delay_after_ms": 0,
        "retry": None,
        "on_fail": None,
        "screenshot_on_fail": True,
        "rerun_safety": "safe",
        "tags": [],
        "params": {"target": {"by": "point", "x": 120, "y": 240}},
    }
    script = make_script([step])
    # 让点击失败，触发失败截图
    def boom(*_args, **_kwargs):
        raise RuntimeError("inject failed")

    runner_env.driver.click = boom  # type: ignore[method-assign]
    run_id, run = run_script(script, timeout=10.0)
    assert run["status"] == "failed", run
    shots = [item for item in get_artifacts(run_id) if item.kind == "screenshot"]
    assert len(shots) == 1
    with Image.open(shots[0].path) as image:
        rgb = image.convert("RGB")
        r, g, b = rgb.getpixel((120, 240))
        assert r > 180 and g < 120 and b < 120, (r, g, b)
    with session_scope() as session:  # 失败截图挂在 failed 步骤上
        row = session.get(models.StepResult, shots[0].step_result_id)
        assert row is not None and row.status == "failed"
