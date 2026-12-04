"""anchored 回放节奏（settings.timeline_mode="anchored"，录制转换脚本生成）。

背景（真机 run #10 实测）：旧 gaps 模式「执行前 sleep(delay_before_ms)」，节点自身执行 +
记账耗时（≈188ms/步）不在间隔里，248 步累积 ≈46s 滞后——「前几步对、跑着跑着就不对」。

anchored：delay_before_ms 是「上一动作起点 → 本步动作起点」的最小间隔；引擎用上一动作
开始执行的活跃时刻做锚，等待 = 间隔 − 已流逝，执行耗时被后续等待吸收。

这些用例跑在真实线程池 + FakeDriver 上，FakeDriver.click 被故意放慢，断言用宽松容差
（只要求「不随步数累积」，不要求毫秒级精确，避免 CI 抖动）。
"""

from __future__ import annotations

import time

from app.runner import engine
from tests.test_runner_kits import (
    click_step,
    get_events,
    get_steps,
    install_selectors,
    make_script,
    run_script,
)
from tests.test_runner_kits import runner_env as runner_env

CLICK_COST_MS = 120
STEP_GAP_MS = 400
STEPS = 6


def _anchored_script(step_count: int = STEPS, gap_ms: int = STEP_GAP_MS, **settings: object) -> dict:
    steps = []
    for index in range(step_count):
        delay = 0 if index == 0 else gap_ms
        steps.append(click_step(f"s{index + 1}", delay_before_ms=delay))
    return make_script(steps, settings={"timeline_mode": "anchored", **settings})


def _slow_click_env(env, cost_ms: int) -> None:
    """让 FakeDriver.click 模拟 adb input tap 的往返耗时。"""
    original = env.driver.click

    def slow_click(x: int, y: int) -> None:
        time.sleep(cost_ms / 1000.0)
        original(x, y)

    env.driver.click = slow_click  # type: ignore[method-assign]


def _intervals(run_id: int) -> list[float]:
    """相邻「动作起点」间隔（ms）：直接取引擎记录的 schedule.interval_ms。

    DB 的 started_at 只有秒级精度，不能用来量几百毫秒的间隔；schedule.interval_ms
    是引擎在动作开始时用 active_elapsed_ms() 算出的「锚 → 本步起点」实际时长。
    """
    values = []
    for step in get_steps(run_id):
        schedule = (step["output"] or {}).get("schedule")
        if schedule is not None:
            values.append(float(schedule["interval_ms"]))
    return values


def test_anchored_absorbs_step_execution_cost(runner_env, monkeypatch) -> None:
    """每次 click 耗 120ms，但相邻动作起点间隔仍 ≈ gap：耗时被后续等待吸收，不累积。"""
    install_selectors(monkeypatch)
    _slow_click_env(runner_env, CLICK_COST_MS)
    wall = _run_and_time(_anchored_script())
    run_id, run = wall["run_id"], wall["run"]
    assert run["status"] == "succeeded", run.get("error")

    intervals = _intervals(run_id)
    assert len(intervals) == STEPS - 1
    # gaps 模式下每个间隔会是 gap + 120ms + 记账；anchored 应该贴着 gap
    for value in intervals:
        assert abs(value - STEP_GAP_MS) <= 150, intervals
    # 墙钟总跨度：gaps 会多出 ~5 × 120ms；anchored 不应累积（留出线程池/DB 抖动余量）
    assert wall["elapsed_ms"] < 5 * STEP_GAP_MS + STEPS * CLICK_COST_MS - 150, wall["elapsed_ms"]


def test_gaps_mode_reproduces_accumulating_drift(runner_env, monkeypatch) -> None:
    """对照组：同样的脚本用 gaps（手写/旧脚本口径）就会逐步累积。

    gaps 模式引擎不写 schedule；用墙钟量整个脚本体的执行时长：
    5 个间隔 × (gap + click 120ms) 明显长于 anchored 的纯 gap 跨度。
    """
    install_selectors(monkeypatch)
    _slow_click_env(runner_env, CLICK_COST_MS)
    script = _anchored_script(timeline_mode="gaps")
    wall = _run_and_time(script)
    assert wall["run"]["status"] == "succeeded", wall["run"].get("error")
    assert all("schedule" not in (step["output"] or {}) for step in get_steps(wall["run_id"]))
    # 间隔累计：gaps 至少 5 × 400ms 等待 + 6 × 120ms 点击 = 2720ms；anchored ≤ 5×400 + 少量
    assert wall["elapsed_ms"] >= 5 * STEP_GAP_MS + STEPS * CLICK_COST_MS, wall["elapsed_ms"]


def _run_and_time(script: dict) -> dict:
    started = time.monotonic()
    run_id, run = run_script(script, timeout=10.0)
    return {"run_id": run_id, "run": run, "elapsed_ms": (time.monotonic() - started) * 1000}


def test_anchored_records_schedule_and_late_does_not_persist(runner_env, monkeypatch) -> None:
    """某一步特别慢 → 该步 late_ms>0，但下一步 wait 把节奏拉回，late 不会传递。"""
    install_selectors(monkeypatch)
    env = runner_env
    original = env.driver.click
    calls = {"n": 0}

    def flaky_click(x: int, y: int) -> None:
        calls["n"] += 1
        # s2 执行慢（比 gap 多 >1s），s3 因此会「迟到」并触发 step_late 提示
        time.sleep((STEP_GAP_MS + 1300) / 1000.0 if calls["n"] == 2 else 0.01)
        original(x, y)

    env.driver.click = flaky_click  # type: ignore[method-assign]
    run_id, run = run_script(_anchored_script(), timeout=10.0)
    assert run["status"] == "succeeded", run.get("error")

    by_id = {step["step_id"]: step for step in get_steps(run_id)}
    schedules = {sid: (step["output"] or {}).get("schedule") for sid, step in by_id.items()}
    # s2 紧跟 s1，按时
    assert schedules["s2"]["late_ms"] == 0
    assert schedules["s2"]["interval_ms"] >= STEP_GAP_MS - 50
    # s3 被 s2 拖慢 → 迟到，且不再等待
    assert schedules["s3"]["late_ms"] > 0
    assert schedules["s3"]["wait_ms"] == 0
    # s4 立刻回到节奏：不再迟到
    assert schedules["s4"]["late_ms"] == 0, schedules["s4"]

    late_events = [event for event in get_events(run_id) if event["type"] == "step_late"]
    assert [event["payload"]["step_id"] for event in late_events] == ["s3"]
    assert late_events[0]["payload"]["late_ms"] == schedules["s3"]["late_ms"]
    assert late_events[0]["payload"]["gap_ms"] == STEP_GAP_MS


def test_gaps_mode_emits_no_schedule_or_late_events(runner_env, monkeypatch) -> None:
    """旧脚本零回归：没有 schedule 输出、没有 step_late 事件。"""
    install_selectors(monkeypatch)
    script = make_script([click_step("s1"), click_step("s2", delay_before_ms=100)])
    run_id, run = run_script(script, timeout=10.0)
    assert run["status"] == "succeeded", run.get("error")
    for step in get_steps(run_id):
        assert "schedule" not in (step["output"] or {})
    assert not [event for event in get_events(run_id) if event["type"] == "step_late"]


def test_anchored_zero_gap_steps_run_back_to_back(runner_env, monkeypatch) -> None:
    """间隔 0 的节点（快速连点）不做锚定等待，立即执行。"""
    install_selectors(monkeypatch)
    script = make_script(
        [click_step("s1"), click_step("s2", delay_before_ms=0), click_step("s3", delay_before_ms=0)],
        settings={"timeline_mode": "anchored"},
    )
    run_id, run = run_script(script, timeout=10.0)
    assert run["status"] == "succeeded", run.get("error")
    for step in get_steps(run_id):
        assert "schedule" not in (step["output"] or {})


def test_timeline_anchors_helper_defaults_to_gaps(runner_env) -> None:
    """手写脚本没有 timeline_mode 字段时按 gaps 处理（不改变旧行为）。"""
    from tests.test_runner_kits import make_ctx

    legacy = make_script([click_step("s1")])
    assert engine._TimelineAnchors(make_ctx(runner_env, legacy)).anchored is False
    anchored = make_script([click_step("s1")], settings={"timeline_mode": "anchored"})
    helper = engine._TimelineAnchors(make_ctx(runner_env, anchored))
    assert helper.anchored is True
    assert helper.anchor_ms is None
    helper.mark("s1", 1234)
    assert helper.anchor_ms == 1234 and helper.anchor_step_id == "s1"
