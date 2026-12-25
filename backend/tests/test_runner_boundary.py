"""Boundary Guard（v0.4.3）：schema/校验、纯规则、引擎场景与留证。"""

from __future__ import annotations

import time

from app import schemas
from app.android.driver import HierarchyNode
from app.runner import boundary, controls, engine, executors
from tests.test_runner_kits import (
    click_step,
    get_artifacts,
    get_events,
    get_steps,
    insert_run,
    insert_script,
    install_selectors,
    make_script,
    make_step,
    run_script,
    wait_run,
)
from tests.test_runner_kits import runner_env as runner_env

GAME = "com.example.fake"
PERM = "com.android.permissioncontroller"
LAUNCHER = "com.android.launcher"


# ---------------------------------------------------------------- helpers
def _node(
    text: str = "",
    bounds: list[int] | None = None,
    *,
    clickable: bool = True,
    desc: str = "",
    rid: str = "",
    visible: bool = True,
) -> HierarchyNode:
    return HierarchyNode(
        class_name="android.widget.Button" if clickable else "android.widget.TextView",
        text=text,
        content_desc=desc,
        resource_id=rid,
        package=GAME,
        bounds=bounds or [100, 600, 400, 700],
        clickable=clickable,
        enabled=True,
        visible=visible,
    )


def _tree(*children: HierarchyNode) -> HierarchyNode:
    return HierarchyNode(
        class_name="android.widget.FrameLayout",
        package=GAME,
        bounds=[0, 0, 1080, 2400],
        children=list(children),
    )


def _normal_tree() -> HierarchyNode:
    return _tree(
        _node("登录", [100, 640, 980, 780], rid="btn_login"),
        _node("目标", [100, 820, 400, 890], clickable=False),
    )


def _popup_tree(
    title: str = "发送通知",
    button_text: str = "允许",
    *,
    extra_buttons: list[tuple[str, list[int]]] | None = None,
) -> HierarchyNode:
    children = [
        _node(title, [100, 1100, 980, 1200], clickable=False),
        _node(button_text, [100, 1300, 400, 1400]),
        _node("拒绝", [600, 1300, 900, 1400]),
    ]
    for text, bounds in extra_buttons or []:
        children.append(_node(text, bounds))
    return _tree(*children)


def _boundary(
    *,
    mode: str = "auto",
    allowed: list[str] | None = None,
    rules: list[dict] | None = None,
    max_handled: int | None = None,
) -> dict:
    payload: dict = {"mode": mode, "allowed_packages": list(allowed if allowed is not None else [GAME])}
    if rules is not None:
        payload["rules"] = rules
    if max_handled is not None:
        payload["max_handled_per_run"] = max_handled
    return payload


def _permission_rule(*, max_per_run: int = 1) -> dict:
    return {
        "id": "allow-notification",
        "when_package": [PERM],
        "when_text_any": ["发送通知"],
        "dismiss": {"type": "click", "target": {"by": "text", "value": "允许"}},
        "max_per_run": max_per_run,
    }


def _script_with_boundary(steps: list[dict], boundary_cfg: dict) -> dict:
    return make_script(steps, settings={"boundary": boundary_cfg})


def _script_data(script: dict) -> schemas.ScriptData:
    return schemas.ScriptData.model_validate(script)


def _popup_events(run_id: int) -> list[dict]:
    return [
        event
        for event in get_events(run_id)
        if event["type"] in {"popup_detected", "popup_handled", "boundary_violation"}
    ]


def _event(run_id: int, event_type: str) -> list[dict]:
    return [event for event in get_events(run_id) if event["type"] == event_type]


# ---------------------------------------------------------------- schema / validation
def test_boundary_defaults_to_off_and_old_script_parses_unchanged() -> None:
    data = {
        "schema_version": 1,
        "name": "旧脚本",
        "steps": [{"id": "s1", "name": "点击", "type": "click", "params": {"target": {"by": "text", "value": "登录"}}}],
    }
    result = schemas.validate_script(data)
    assert result["valid"] is True
    assert result["script"].settings.boundary.mode == "off"
    assert result["script"].settings.boundary.rules == []
    # boundary: null 也按 off 处理
    result = schemas.validate_script({**data, "settings": {"boundary": None}})
    assert result["valid"] is True
    assert result["script"].settings.boundary.mode == "off"


def test_boundary_validation_errors_and_warning() -> None:
    base = {
        "schema_version": 1,
        "name": "边界脚本",
        "steps": [{"id": "s1", "name": "点击", "type": "click", "params": {"target": {"by": "text", "value": "登录"}}}],
    }

    def validate(boundary_cfg: dict) -> dict:
        return schemas.validate_script({**base, "settings": {"boundary": boundary_cfg}})

    missing_allowed = validate({"mode": "auto"})
    assert missing_allowed["valid"] is False
    assert any(item["code"] == "boundary_allowed_packages_required" for item in missing_allowed["errors"])

    blank_allowed = validate({"mode": "strict", "allowed_packages": [" "]})
    assert blank_allowed["valid"] is False
    assert any(item["code"] == "boundary_invalid_package" for item in blank_allowed["errors"])

    duplicate_allowed = validate({"mode": "strict", "allowed_packages": [GAME, GAME]})
    assert any(item["code"] == "boundary_duplicate_package" for item in duplicate_allowed["errors"])

    duplicate_rule = validate(
        {
            "mode": "auto",
            "allowed_packages": [GAME],
            "rules": [
                _permission_rule(),
                {**_permission_rule(), "id": "allow-notification"},
            ],
        }
    )
    assert any(item["code"] == "boundary_duplicate_rule_id" for item in duplicate_rule["errors"])

    blank_rule_pkg = validate(
        {"mode": "auto", "allowed_packages": [GAME], "rules": [{**_permission_rule(), "when_package": [" "]}]}
    )
    assert any(item["code"] == "boundary_invalid_package" for item in blank_rule_pkg["errors"])

    in_app_missing_text = validate(
        {
            "mode": "auto",
            "allowed_packages": [GAME],
            "rules": [
                {
                    "id": "in-app",
                    "when_package": [GAME],
                    "dismiss": {"type": "key", "key": "back"},
                }
            ],
        }
    )
    assert any(item["code"] == "boundary_in_app_text_required" for item in in_app_missing_text["errors"])

    for bad_dismiss in (
        {"type": "click", "target": {"by": "point", "x": 1, "y": 2}},
        {"type": "click", "target": {"by": "xpath", "value": "//node"}},
        {"type": "click", "target": {"by": "text", "value": "允许", "index": 1}},
        {"type": "key", "key": "home"},
    ):
        bad = validate(
            {
                "mode": "auto",
                "allowed_packages": [GAME],
                "rules": [
                    {
                        "id": "bad-dismiss",
                        "when_package": [PERM],
                        "dismiss": bad_dismiss,
                    }
                ],
            }
        )
        assert bad["valid"] is False

    out_of_range = validate(
        {"mode": "auto", "allowed_packages": [GAME], "max_handled_per_run": 101, "rules": []}
    )
    assert out_of_range["valid"] is False
    out_of_range_rule = validate(
        {
            "mode": "auto",
            "allowed_packages": [GAME],
            "rules": [{**_permission_rule(), "max_per_run": 21}],
        }
    )
    assert out_of_range_rule["valid"] is False

    strict_with_rules = validate(
        {"mode": "strict", "allowed_packages": [GAME], "rules": [_permission_rule()]}
    )
    assert strict_with_rules["valid"] is True
    assert any(item["code"] == "boundary_rules_ignored" for item in strict_with_rules["warnings"])


def test_boundary_resource_id_is_normalized() -> None:
    script = _script_with_boundary(
        [click_step("s1")],
        {
            "mode": "auto",
            "allowed_packages": [GAME],
            "rules": [
                {
                    "id": "rid-rule",
                    "when_package": [PERM],
                    "dismiss": {
                        "type": "click",
                        "target": {"by": "resource_id", "value": f"{PERM}:id/allow_btn"},
                    },
                }
            ],
        },
    )
    result = schemas.validate_script(script)
    assert result["valid"] is True
    target = result["script"].settings.boundary.rules[0].dismiss.target
    assert target.by == "resource_id"
    assert target.value == "allow_btn"


# ---------------------------------------------------------------- 纯规则
def test_visible_text_matching_ignores_invisible_nodes() -> None:
    tree = _tree(
        _node("隐藏公告", [0, 0, 100, 100], clickable=False, visible=False),
        _node("维护公告", [100, 100, 500, 200], clickable=False, desc="关闭按钮"),
    )
    assert boundary.match_visible_text(tree, ["隐藏公告"]) is None
    assert boundary.match_visible_text(tree, ["公告"]) == "维护公告"
    assert boundary.match_visible_text(tree, ["关闭"]) == "关闭按钮"


def test_resolve_click_target_unique_missing_ambiguous_and_out_of_screen() -> None:
    screen = (1080, 2400)
    target = {"by": "text", "value": "允许"}
    action, error = boundary.resolve_click_target(_tree(_node("允许", [100, 200, 300, 400])), target, screen)
    assert error is None and action == {"type": "click", "x": 200, "y": 300}

    action, error = boundary.resolve_click_target(_tree(_node("拒绝", [100, 200, 300, 400])), target, screen)
    assert action is None and error == boundary.REASON_TARGET_NOT_FOUND

    ambiguous = _tree(
        _node("允许", [100, 200, 300, 400]),
        _node("允许", [500, 200, 700, 400]),
    )
    action, error = boundary.resolve_click_target(ambiguous, target, screen)
    assert action is None and error == boundary.REASON_TARGET_AMBIGUOUS

    off_screen = _tree(_node("允许", [900, 2300, 1300, 2500]))
    action, error = boundary.resolve_click_target(off_screen, target, screen)
    assert action is None and error == boundary.REASON_TARGET_NOT_FOUND

    # resource_id 按本地 ID 匹配
    rid_tree = _tree(_node("", [100, 200, 300, 400], rid=f"{GAME}:id/allow_btn"))
    action, error = boundary.resolve_click_target(
        rid_tree,
        {"by": "resource_id", "value": "allow_btn"},
        screen,
    )
    assert error is None and action is not None


def _detect_ctx(driver, boundary_cfg: dict) -> object:
    class Ctx:
        pass

    ctx = Ctx()
    ctx.driver = driver
    ctx.boundary_state = boundary.BoundaryState(schemas.BoundarySettings.model_validate(boundary_cfg))
    return ctx


def test_detect_auto_rule_selection_order_and_reasons() -> None:
    from app.android.driver import FakeDriver

    driver = FakeDriver(serial="fake-test")
    driver.foreground = {"package": PERM, "activity": ".GrantPermissionsActivity"}
    driver.set_hierarchy(_popup_tree())

    ctx = _detect_ctx(
        driver,
        _boundary(rules=[_permission_rule()]),
    )
    detection = boundary.detect(ctx)
    assert detection.kind == "handle"
    assert detection.rule_id == "allow-notification"
    assert detection.action == {"type": "click", "x": 250, "y": 1350}

    # 规则 1 目标缺失、规则 2 可执行 → 选规则 2
    rule2 = {
        "id": "rule-2",
        "when_package": [PERM],
        "when_text_any": ["发送通知"],
        "dismiss": {"type": "key", "key": "back"},
    }
    ctx = _detect_ctx(
        driver,
        _boundary(
            rules=[
                {
                    **_permission_rule(),
                    "id": "rule-1",
                    "dismiss": {"type": "click", "target": {"by": "text", "value": "不存在按钮"}},
                },
                rule2,
            ]
        ),
    )
    detection = boundary.detect(ctx)
    assert detection.kind == "handle"
    assert detection.rule_id == "rule-2"
    assert detection.action == {"type": "key", "key": "back"}

    # 规则 1 目标缺失、规则 2 次数耗尽 → 报第一个 blocker target_not_found
    ctx = _detect_ctx(
        driver,
        _boundary(
            rules=[
                {
                    **_permission_rule(),
                    "id": "rule-1",
                    "dismiss": {"type": "click", "target": {"by": "text", "value": "不存在按钮"}},
                },
                {**rule2, "max_per_run": 1},
            ]
        ),
    )
    ctx.boundary_state.rule_counts["rule-2"] = 1
    detection = boundary.detect(ctx)
    assert detection.kind == "violation"
    assert detection.code == boundary.POPUP_UNHANDLED
    assert detection.reason == boundary.REASON_TARGET_NOT_FOUND
    assert detection.rule_id == "rule-1"

    # 全部规则耗尽 → rule_exhausted
    ctx = _detect_ctx(driver, _boundary(rules=[{**_permission_rule(), "max_per_run": 1}]))
    ctx.boundary_state.rule_counts["allow-notification"] = 1
    detection = boundary.detect(ctx)
    assert detection.kind == "violation"
    assert detection.reason == boundary.REASON_RULE_EXHAUSTED

    # 总次数上限优先于规则选择
    ctx = _detect_ctx(driver, _boundary(rules=[_permission_rule()], max_handled=1))
    ctx.boundary_state.handled_count = 1
    detection = boundary.detect(ctx)
    assert detection.kind == "violation"
    assert detection.reason == boundary.REASON_RUN_LIMIT_EXCEEDED

    # 无规则且包不允许 → no_rule_matched
    ctx = _detect_ctx(driver, _boundary(rules=[]))
    detection = boundary.detect(ctx)
    assert detection.kind == "violation"
    assert detection.code == boundary.APP_ESCAPED
    assert detection.reason == boundary.REASON_NO_RULE_MATCHED


def test_detect_probe_failure_fail_closed() -> None:
    from app.android.driver import FakeDriver

    driver = FakeDriver(serial="fake-test")
    monkeypatch_holder = driver

    def broken_current_app():
        raise RuntimeError("boom")

    monkeypatch_holder.current_app = broken_current_app  # type: ignore[method-assign]
    ctx = _detect_ctx(driver, _boundary(mode="strict", allowed=[GAME], rules=[]))
    detection = boundary.detect(ctx)
    assert detection.kind == "violation"
    assert detection.code == boundary.APP_ESCAPED
    assert detection.reason == boundary.REASON_PROBE_FAILED


# ---------------------------------------------------------------- 引擎场景
def test_off_mode_adds_no_boundary_probes_or_events(runner_env, monkeypatch) -> None:
    install_selectors(monkeypatch)
    driver = runner_env.driver
    calls = {"current_app": 0, "dump": 0}
    original_current = driver.current_app
    original_dump = driver.dump_hierarchy

    def counting_current():
        calls["current_app"] += 1
        return original_current()

    def counting_dump():
        calls["dump"] += 1
        return original_dump()

    monkeypatch.setattr(driver, "current_app", counting_current)
    monkeypatch.setattr(driver, "dump_hierarchy", counting_dump)
    script = make_script([click_step("s1")])
    run_id, run = run_script(script)
    assert run["status"] == "succeeded"
    assert calls == {"current_app": 0, "dump": 0}
    assert _popup_events(run_id) == []


def test_strict_click_blocked_before_injection_with_evidence(runner_env, monkeypatch) -> None:
    stub = install_selectors(monkeypatch)
    driver = runner_env.driver

    def resolve_changes_foreground(
        driver,
        target,
        timeout_ms=0,
        poll_interval_ms=350,
        should_abort=None,
        on_poll=None,
    ):
        driver.foreground = {"package": LAUNCHER, "activity": None}
        return stub.resolve_target(
            driver,
            target,
            timeout_ms=timeout_ms,
            poll_interval_ms=poll_interval_ms,
            should_abort=should_abort,
        )

    monkeypatch.setattr(executors, "resolve_target", resolve_changes_foreground)
    script = _script_with_boundary(
        [click_step("s1"), click_step("s2")],
        _boundary(mode="strict", allowed=[GAME], rules=[]),
    )
    run_id, run = run_script(script)

    assert run["status"] == "failed"
    assert run["error"]["code"] == boundary.APP_ESCAPED
    assert driver.calls_of("click") == []
    steps = get_steps(run_id)
    assert [(step["step_id"], step["status"]) for step in steps] == [("s1", "failed"), ("s2", "skipped")]
    error = steps[0]["error"]
    assert error["code"] == boundary.APP_ESCAPED
    assert error["details"]["reason"] == boundary.REASON_UNEXPECTED_PACKAGE
    assert error["details"]["package"] == LAUNCHER
    artifact_id = error["details"]["artifact_id"]

    artifacts = get_artifacts(run_id)
    boundary_artifacts = [row for row in artifacts if row.kind == "screenshot"]
    assert len(boundary_artifacts) == 1
    artifact = boundary_artifacts[0]
    assert artifact.id == artifact_id
    assert artifact.step_result_id == steps[0]["id"]
    assert artifact.name.endswith("-boundary")
    assert artifact.meta["source"] == "boundary"
    assert artifact.meta["reason"] == boundary.REASON_UNEXPECTED_PACKAGE

    events = get_events(run_id)
    types = [event["type"] for event in events]
    assert "popup_detected" in types and "boundary_violation" in types and "error" in types
    assert types.index("boundary_violation") < types.index("error")
    detected = next(event for event in events if event["type"] == "popup_detected")
    assert detected["payload"]["rule_id"] is None
    assert detected["payload"]["package"] == LAUNCHER
    violation = next(event for event in events if event["type"] == "boundary_violation")
    assert violation["payload"]["code"] == boundary.APP_ESCAPED
    assert violation["payload"]["reason"] == boundary.REASON_UNEXPECTED_PACKAGE
    assert violation["payload"]["artifact_id"] == artifact_id


def test_auto_system_popup_clicked_verified_and_node_rerun(runner_env) -> None:
    driver = runner_env.driver
    driver.foreground = {"package": PERM, "activity": ".GrantPermissionsActivity"}
    driver.set_hierarchy(_popup_tree())
    clicks: list[tuple[int, int]] = []
    original_click = driver.click

    def click(x: int, y: int) -> None:
        original_click(x, y)
        clicks.append((x, y))
        if (x, y) == (250, 1350):
            driver.foreground = {"package": GAME, "activity": ".MainActivity"}
            driver.set_hierarchy(_normal_tree())

    driver.click = click  # type: ignore[method-assign]
    script = _script_with_boundary(
        [click_step("s1")],
        _boundary(rules=[_permission_rule()]),
    )
    run_id, run = run_script(script)

    assert run["status"] == "succeeded", run
    steps = get_steps(run_id)
    assert [(step["step_id"], step["status"], step["attempts"]) for step in steps] == [("s1", "passed", 1)]
    assert clicks == [(250, 1350), (540, 710)]
    events = get_events(run_id)
    types = [event["type"] for event in events]
    assert types.count("step_started") == 1
    assert types.count("step_retry") == 0
    detected = next(event for event in events if event["type"] == "popup_detected")
    assert detected["payload"]["rule_id"] == "allow-notification"
    assert detected["payload"]["matched_text"] == "发送通知"
    handled = next(event for event in events if event["type"] == "popup_handled")
    assert handled["payload"]["rule_id"] == "allow-notification"
    assert handled["payload"]["package_before"] == PERM
    assert handled["payload"]["package_after"] == GAME
    assert handled["payload"]["action"] == "click"
    assert handled["payload"]["rule_handled_count"] == 1
    assert handled["payload"]["run_handled_count"] == 1
    assert handled["payload"]["duration_ms"] >= 0
    assert "boundary_violation" not in types


def test_in_app_popup_rule_and_no_false_positive_without_rule(runner_env, monkeypatch) -> None:
    install_selectors(monkeypatch)
    driver = runner_env.driver
    normal = _normal_tree()
    popup = _tree(
        _node("登录", [100, 640, 980, 780], rid="btn_login"),
        _node("维护公告", [100, 1000, 980, 1100], clickable=False),
        _node("关闭", [100, 1200, 400, 1300]),
    )
    driver.set_hierarchy(popup)
    driver.foreground = {"package": GAME, "activity": ".MainActivity"}
    clicks: list[tuple[int, int]] = []
    original_click = driver.click

    def click(x: int, y: int) -> None:
        original_click(x, y)
        clicks.append((x, y))
        if (x, y) == (250, 1250):
            driver.set_hierarchy(normal)

    driver.click = click  # type: ignore[method-assign]
    rule = {
        "id": "game-notice",
        "when_package": [GAME],
        "when_text_any": ["维护公告"],
        "dismiss": {"type": "click", "target": {"by": "text", "value": "关闭"}},
        "max_per_run": 2,
    }
    script = _script_with_boundary([click_step("s1")], _boundary(rules=[rule]))
    run_id, run = run_script(script)
    assert run["status"] == "succeeded", run
    assert clicks == [(250, 1250), (540, 710)]
    handled = next(event for event in get_events(run_id) if event["type"] == "popup_handled")
    assert handled["payload"]["rule_id"] == "game-notice"

    # 未声明规则时 auto 不误判、不额外点击、不 dump
    driver.foreground = {"package": GAME, "activity": ".MainActivity"}
    driver.set_hierarchy(popup)
    dump_calls = {"n": 0}
    original_dump = driver.dump_hierarchy

    def counting_dump():
        dump_calls["n"] += 1
        return original_dump()

    driver.dump_hierarchy = counting_dump  # type: ignore[method-assign]
    driver.click = original_click  # type: ignore[method-assign]
    driver.calls.clear()
    script2 = _script_with_boundary([click_step("s1")], _boundary(rules=[]))
    run_id2, run2 = run_script(script2)
    assert run2["status"] == "succeeded"
    assert dump_calls["n"] == 0  # stub/无 selectors 时：允许包且无应用内规则不 dump
    assert len(driver.calls_of("click")) == 1
    assert _popup_events(run_id2) == []


def test_unknown_popup_and_target_problems_do_not_click(runner_env, monkeypatch) -> None:
    install_selectors(monkeypatch)
    driver = runner_env.driver
    driver.foreground = {"package": PERM, "activity": ".GrantPermissionsActivity"}
    driver.set_hierarchy(_popup_tree(button_text="其他按钮"))

    # 无规则 → APP_ESCAPED/no_rule_matched
    script = _script_with_boundary([click_step("s1")], _boundary(rules=[]))
    run_id, run = run_script(script)
    assert run["status"] == "failed"
    assert run["error"]["code"] == boundary.APP_ESCAPED
    assert run["error"]["details"]["reason"] == boundary.REASON_NO_RULE_MATCHED
    assert driver.calls_of("click") == []
    assert get_steps(run_id)[0]["error"]["code"] == boundary.APP_ESCAPED

    # 目标缺失 → POPUP_UNHANDLED/target_not_found，零点击
    driver.foreground = {"package": PERM, "activity": ".GrantPermissionsActivity"}
    driver.set_hierarchy(_popup_tree(button_text="其他按钮"))
    driver.calls.clear()
    script2 = _script_with_boundary([click_step("s1")], _boundary(rules=[_permission_rule()]))
    run_id2, run2 = run_script(script2)
    assert run2["status"] == "failed"
    assert run2["error"]["code"] == boundary.POPUP_UNHANDLED
    assert run2["error"]["details"]["reason"] == boundary.REASON_TARGET_NOT_FOUND
    assert driver.calls_of("click") == []

    # 多个同名按钮 → target_ambiguous，零点击
    driver.foreground = {"package": PERM, "activity": ".GrantPermissionsActivity"}
    driver.set_hierarchy(
        _popup_tree(extra_buttons=[("允许", [500, 1300, 800, 1400])])
    )
    driver.calls.clear()
    script3 = _script_with_boundary([click_step("s1")], _boundary(rules=[_permission_rule()]))
    run_id3, run3 = run_script(script3)
    assert run3["status"] == "failed"
    assert run3["error"]["details"]["reason"] == boundary.REASON_TARGET_AMBIGUOUS
    assert driver.calls_of("click") == []


def test_wait_until_and_when_polling_interrupted_and_rerun(runner_env, monkeypatch) -> None:
    driver = runner_env.driver
    normal = _normal_tree()
    popup = _popup_tree()
    driver.set_hierarchy(_tree(_node("空页面", [0, 0, 100, 100], clickable=False)))
    original_dump = driver.dump_hierarchy
    dump_calls = {"n": 0}
    clicks: list[tuple[int, int]] = []
    original_click = driver.click

    def dump_switch_once():
        dump_calls["n"] += 1
        if dump_calls["n"] == 1:
            driver.foreground = {"package": PERM, "activity": ".GrantPermissionsActivity"}
            driver.set_hierarchy(popup)
            return popup
        return original_dump()

    def click(x: int, y: int) -> None:
        original_click(x, y)
        clicks.append((x, y))
        if (x, y) == (250, 1350):
            driver.foreground = {"package": GAME, "activity": ".MainActivity"}
            driver.set_hierarchy(normal)

    monkeypatch.setattr(driver, "dump_hierarchy", dump_switch_once)
    monkeypatch.setattr(driver, "click", click)
    wait = make_step(
        "s1",
        "wait",
        {"mode": "until", "target": {"by": "text", "value": "目标"}, "state": "visible", "timeout_ms": 3000},
    )
    script = _script_with_boundary([wait], _boundary(rules=[_permission_rule()]))
    run_id, run = run_script(script)
    assert run["status"] == "succeeded", (run["error"], get_steps(run_id)[0]["error"], [e["type"] for e in get_events(run_id)])
    steps = get_steps(run_id)
    assert [(step["step_id"], step["status"], step["attempts"]) for step in steps] == [("s1", "passed", 1)]
    assert clicks == [(250, 1350)]
    types = [event["type"] for event in get_events(run_id)]
    assert types.count("step_started") == 1
    assert types.count("step_retry") == 0
    assert types.count("popup_handled") == 1

    # when 轮询中弹窗打断：when 从头重跑，step_started 只发一次
    driver.calls.clear()
    driver.set_hierarchy(_tree(_node("空页面", [0, 0, 100, 100], clickable=False)))
    driver.foreground = {"package": GAME, "activity": ".MainActivity"}
    dump_calls["n"] = 0
    clicks.clear()

    def dump_switch_when():
        dump_calls["n"] += 1
        if dump_calls["n"] == 1:
            driver.foreground = {"package": PERM, "activity": ".GrantPermissionsActivity"}
            driver.set_hierarchy(popup)
            return popup
        return original_dump()

    monkeypatch.setattr(driver, "dump_hierarchy", dump_switch_when)
    step = click_step(
        "s1",
        when={
            "mode": "require",
            "timeout_ms": 3000,
            "poll_interval_ms": 100,
            "condition": {"type": "target", "target": {"by": "text", "value": "目标"}, "state": "visible"},
        },
    )
    script2 = _script_with_boundary([step], _boundary(rules=[_permission_rule()]))
    run_id2, run2 = run_script(script2)
    assert run2["status"] == "succeeded", run2
    types2 = [event["type"] for event in get_events(run_id2)]
    assert types2.count("when_started") == 1
    assert types2.count("when_result") == 1
    assert types2.count("step_started") == 1
    assert types2.count("popup_handled") == 1
    assert [step["status"] for step in get_steps(run_id2)] == ["passed"]
    assert clicks == [(250, 1350), (540, 710)]


def test_verify_failed_when_popup_stays_and_no_click_loop(runner_env) -> None:
    driver = runner_env.driver
    driver.foreground = {"package": PERM, "activity": ".GrantPermissionsActivity"}
    driver.set_hierarchy(_popup_tree())
    clicks: list[tuple[int, int]] = []
    original_click = driver.click

    def click(x: int, y: int) -> None:
        original_click(x, y)
        clicks.append((x, y))

    driver.click = click  # type: ignore[method-assign]
    script = _script_with_boundary([click_step("s1")], _boundary(rules=[_permission_rule()]))
    run_id, run = run_script(script, timeout=8.0)

    assert run["status"] == "failed"
    assert run["error"]["code"] == boundary.POPUP_UNHANDLED
    assert run["error"]["details"]["reason"] == boundary.REASON_VERIFY_FAILED
    assert clicks == [(250, 1350)]  # 只点一次，不循环点
    events = get_events(run_id)
    assert len([event for event in events if event["type"] == "popup_detected"]) == 1
    assert not [event for event in events if event["type"] == "popup_handled"]
    assert len([event for event in events if event["type"] == "boundary_violation"]) == 1


def test_stop_during_boundary_verification_is_stopped_not_boundary_error(runner_env) -> None:
    driver = runner_env.driver
    driver.foreground = {"package": PERM, "activity": ".GrantPermissionsActivity"}
    driver.set_hierarchy(_popup_tree())
    script = _script_with_boundary([click_step("s1")], _boundary(rules=[_permission_rule()]))
    run_id = insert_run(script)
    original_click = driver.click

    def click(x: int, y: int) -> None:
        original_click(x, y)
        if (x, y) == (250, 1350):
            controls.request_stop(run_id)

    driver.click = click  # type: ignore[method-assign]
    engine.start_run(run_id)
    run = wait_run(run_id)

    assert run["status"] == "stopped"
    assert run["error"]["code"] == "STOPPED"
    events = get_events(run_id)
    assert [event for event in events if event["type"] == "boundary_violation"] == []
    assert [event for event in events if event["type"] == "popup_handled"] == []
    assert len(driver.calls_of("click")) == 1


def test_rule_exhausted_and_run_limit_across_rules(runner_env) -> None:
    driver = runner_env.driver
    original_click = driver.click
    clicks: list[tuple[int, int]] = []

    def click(x: int, y: int) -> None:
        original_click(x, y)
        clicks.append((x, y))
        if (x, y) == (250, 1350):
            driver.foreground = {"package": GAME, "activity": ".MainActivity"}
            driver.set_hierarchy(_normal_tree())
        elif (x, y) == (540, 710):
            # 第一节点点击登录后再弹一次弹窗（用于验证规则/运行总次数上限）
            driver.foreground = {"package": PERM, "activity": ".GrantPermissionsActivity"}
            driver.set_hierarchy(_popup_tree())

    driver.click = click  # type: ignore[method-assign]

    # 同一规则 max_per_run=1：第二次弹窗 → rule_exhausted，零点击
    driver.foreground = {"package": PERM, "activity": ".GrantPermissionsActivity"}
    driver.set_hierarchy(_popup_tree())
    script = _script_with_boundary(
        [click_step("s1"), click_step("s2")],
        _boundary(rules=[_permission_rule(max_per_run=1)]),
    )
    run_id, run = run_script(script)
    assert run["status"] == "failed"
    assert run["error"]["code"] == boundary.POPUP_UNHANDLED
    assert run["error"]["details"]["reason"] == boundary.REASON_RULE_EXHAUSTED
    assert clicks == [(250, 1350), (540, 710)]
    steps = get_steps(run_id)
    assert [(step["step_id"], step["status"]) for step in steps] == [("s1", "passed"), ("s2", "failed")]
    assert steps[1]["error"]["details"]["reason"] == boundary.REASON_RULE_EXHAUSTED

    # 总次数上限 max_handled_per_run=1：第二条规则命中但总次数已满 → run_limit_exceeded
    driver.calls.clear()
    clicks.clear()
    driver.foreground = {"package": PERM, "activity": ".GrantPermissionsActivity"}
    driver.set_hierarchy(_popup_tree())
    rule2 = {
        "id": "second-rule",
        "when_package": [PERM],
        "when_text_any": ["发送通知"],
        "dismiss": {"type": "key", "key": "back"},
        "max_per_run": 2,
    }
    script2 = _script_with_boundary(
        [click_step("s1"), click_step("s2")],
        _boundary(rules=[_permission_rule(max_per_run=2), rule2], max_handled=1),
    )
    run_id2, run2 = run_script(script2)
    assert run2["status"] == "failed"
    assert run2["error"]["code"] == boundary.POPUP_UNHANDLED
    assert run2["error"]["details"]["reason"] == boundary.REASON_RUN_LIMIT_EXCEEDED
    assert clicks == [(250, 1350), (540, 710)]


def test_input_target_and_injected_popup_does_not_rerun_input(runner_env, monkeypatch) -> None:
    install_selectors(monkeypatch)
    driver = runner_env.driver
    driver.foreground = {"package": GAME, "activity": ".MainActivity"}
    driver.set_hierarchy(_normal_tree())
    original_click = driver.click
    clicks: list[tuple[int, int]] = []

    def click(x: int, y: int) -> None:
        original_click(x, y)
        clicks.append((x, y))
        if len(clicks) == 1:
            # 输入节点隐式 target 点击后弹出权限弹窗：本节点已注入，不截断重跑
            driver.foreground = {"package": PERM, "activity": ".GrantPermissionsActivity"}
            driver.set_hierarchy(_popup_tree())
        elif (x, y) == (250, 1350):
            driver.foreground = {"package": GAME, "activity": ".MainActivity"}
            driver.set_hierarchy(_normal_tree())

    driver.click = click  # type: ignore[method-assign]
    input_step = make_step(
        "s1",
        "input",
        {
            "text": "alice",
            "target": {"by": "text", "value": "账号"},
            "clear_first": True,
            "hide_keyboard": True,
        },
    )
    script = _script_with_boundary(
        [input_step, click_step("s2")],
        _boundary(rules=[_permission_rule()]),
    )
    run_id, run = run_script(script)

    assert run["status"] == "succeeded", run
    steps = get_steps(run_id)
    assert [(step["step_id"], step["status"], step["attempts"]) for step in steps] == [
        ("s1", "passed", 1),
        ("s2", "passed", 1),
    ]
    assert len(driver.calls_of("input_text")) == 1
    assert len(driver.calls_of("clear_text")) == 1
    assert len(driver.calls_of("hide_keyboard")) == 1
    assert clicks == [(540, 710), (250, 1350), (540, 710)]
    events = get_events(run_id)
    assert len([event for event in events if event["type"] == "popup_detected"]) == 1
    assert len([event for event in events if event["type"] == "popup_handled"]) == 1


def test_input_target_click_gated_before_injection_when_popup_visible(runner_env, monkeypatch) -> None:
    install_selectors(monkeypatch)
    driver = runner_env.driver
    driver.foreground = {"package": PERM, "activity": ".GrantPermissionsActivity"}
    driver.set_hierarchy(_popup_tree())
    original_click = driver.click
    clicks: list[tuple[int, int]] = []

    def click(x: int, y: int) -> None:
        original_click(x, y)
        clicks.append((x, y))
        if (x, y) == (250, 1350):
            driver.foreground = {"package": GAME, "activity": ".MainActivity"}
            driver.set_hierarchy(_normal_tree())

    driver.click = click  # type: ignore[method-assign]
    input_step = make_step(
        "s1",
        "input",
        {"text": "alice", "target": {"by": "text", "value": "账号"}, "clear_first": False},
    )
    script = _script_with_boundary([input_step], _boundary(rules=[_permission_rule()]))
    run_id, run = run_script(script)
    assert run["status"] == "succeeded", run
    # 先点“允许”关闭弹窗，再点 target 并输入；target 点击被闸门拦截过一次但零误点
    assert clicks == [(250, 1350), (540, 710)]
    assert len(driver.calls_of("input_text")) == 1
    assert get_steps(run_id)[0]["status"] == "passed"


def test_sub_script_uses_root_boundary_and_error_not_swallowed(runner_env, monkeypatch) -> None:
    install_selectors(monkeypatch)
    driver = runner_env.driver
    child = make_script(
        [click_step("c1")],
        name="子脚本",
        settings={"boundary": {"mode": "auto", "allowed_packages": [LAUNCHER]}},
    )
    child_id = insert_script(child, script_id="child-boundary")
    root = _script_with_boundary(
        [
            make_step(
                "s1",
                "sub_script",
                {"script_id": child_id, "variables": {}},
                on_fail={"action": "continue"},
            ),
            click_step("s2"),
        ],
        _boundary(mode="strict", allowed=[GAME], rules=[]),
    )
    driver.foreground = {"package": LAUNCHER, "activity": None}
    run_id, run = run_script(root)

    assert run["status"] == "failed"
    assert run["error"]["code"] == boundary.APP_ESCAPED
    assert driver.calls_of("click") == []
    steps = get_steps(run_id)
    root_steps = [step for step in steps if step["step_id"] in {"s1", "s2"}]
    assert [(step["step_id"], step["status"]) for step in root_steps] == [("s1", "failed"), ("s2", "skipped")]
    assert root_steps[0]["error"]["code"] == boundary.APP_ESCAPED
    assert root_steps[0]["error"].get("handled") is not True
    child_steps = [step for step in steps if step["step_id"] == "c1"]
    assert child_steps and child_steps[0]["error"]["code"] == boundary.APP_ESCAPED


def test_boundary_rerun_not_counted_in_max_steps_and_outside_node_timeout(runner_env) -> None:
    runner_env.configure({"engine.max_steps": 1})
    driver = runner_env.driver
    driver.foreground = {"package": PERM, "activity": ".GrantPermissionsActivity"}
    driver.set_hierarchy(_popup_tree())
    original_click = driver.click
    clicks: list[tuple[int, int]] = []

    def click(x: int, y: int) -> None:
        if (x, y) == (250, 1350):
            time.sleep(0.15)  # 边界处置耗时超过节点 timeout_ms=100
        original_click(x, y)
        clicks.append((x, y))
        if (x, y) == (250, 1350):
            driver.foreground = {"package": GAME, "activity": ".MainActivity"}
            driver.set_hierarchy(_normal_tree())

    driver.click = click  # type: ignore[method-assign]
    script = _script_with_boundary(
        [click_step("s1", timeout_ms=100)],
        _boundary(rules=[_permission_rule()]),
    )
    run_id, run = run_script(script)
    assert run["status"] == "succeeded", run
    steps = get_steps(run_id)
    assert [(step["step_id"], step["status"], step["attempts"]) for step in steps] == [("s1", "passed", 1)]
    assert clicks == [(250, 1350), (540, 710)]


def test_assert_and_screenshot_read_actions_interrupted(runner_env, monkeypatch) -> None:
    stub = install_selectors(monkeypatch)
    driver = runner_env.driver
    original_click = driver.click
    clicks: list[tuple[int, int]] = []

    def click(x: int, y: int) -> None:
        original_click(x, y)
        clicks.append((x, y))
        if (x, y) == (250, 1350):
            driver.foreground = {"package": GAME, "activity": ".MainActivity"}
            driver.set_hierarchy(_normal_tree())

    driver.click = click  # type: ignore[method-assign]

    # assert 读动作开始前评估 → 处理弹窗后重跑
    driver.foreground = {"package": PERM, "activity": ".GrantPermissionsActivity"}
    driver.set_hierarchy(_popup_tree())
    assert_step = make_step(
        "s1",
        "assert",
        {"kind": "exists", "target": {"by": "text", "value": "登录"}},
    )
    script = _script_with_boundary([assert_step], _boundary(rules=[_permission_rule()]))
    run_id, run = run_script(script)
    assert run["status"] == "succeeded", run
    assert get_steps(run_id)[0]["status"] == "passed"
    assert clicks == [(250, 1350)]
    assert stub.check_calls  # 弹窗处理后执行了断言检查
    assert len([event for event in get_events(run_id) if event["type"] == "assert_result"]) == 1

    # screenshot 读动作开始前评估 → 处理弹窗后重跑并正常产出截图
    driver.calls.clear()
    clicks.clear()
    driver.foreground = {"package": PERM, "activity": ".GrantPermissionsActivity"}
    driver.set_hierarchy(_popup_tree())
    shot_step = make_step("s1", "screenshot", {"name": "shot"})
    script2 = _script_with_boundary([shot_step], _boundary(rules=[_permission_rule()]))
    run_id2, run2 = run_script(script2)
    assert run2["status"] == "succeeded", run2
    assert get_steps(run_id2)[0]["status"] == "passed"
    assert clicks == [(250, 1350)]
    assert len([event for event in get_events(run_id2) if event["type"] == "popup_handled"]) == 1
    arts = get_artifacts(run_id2)
    assert len([row for row in arts if row.kind == "screenshot"]) == 1
    assert len([row for row in arts if row.kind == "metrics"]) == 1


def test_verification_probe_failure_is_popup_unhandled_probe_failed(runner_env, monkeypatch) -> None:
    driver = runner_env.driver
    driver.foreground = {"package": PERM, "activity": ".GrantPermissionsActivity"}
    driver.set_hierarchy(_popup_tree())
    original_current = driver.current_app
    calls = {"n": 0}

    def current_app():
        calls["n"] += 1
        if calls["n"] >= 3:  # 第 1 次边界检测、第 2 次 resolve 重读；验证阶段第 3 次失败
            raise RuntimeError("probe broken during verify")
        return original_current()

    monkeypatch.setattr(driver, "current_app", current_app)
    script = _script_with_boundary([click_step("s1")], _boundary(rules=[_permission_rule()]))
    run_id, run = run_script(script)
    assert run["status"] == "failed"
    assert run["error"]["code"] == boundary.POPUP_UNHANDLED
    assert run["error"]["details"]["reason"] == boundary.REASON_PROBE_FAILED
    assert len(driver.calls_of("click")) == 1


def test_evidence_screenshot_failure_does_not_block_termination(runner_env, monkeypatch) -> None:
    install_selectors(monkeypatch)
    driver = runner_env.driver
    driver.foreground = {"package": LAUNCHER, "activity": None}

    def broken_screenshot():
        raise RuntimeError("screencap broken")

    monkeypatch.setattr(driver, "screenshot", broken_screenshot)
    script = _script_with_boundary([click_step("s1")], _boundary(mode="strict", allowed=[GAME], rules=[]))
    run_id, run = run_script(script)
    assert run["status"] == "failed"
    assert run["error"]["code"] == boundary.APP_ESCAPED
    assert "artifact_id" not in run["error"]["details"]
    assert [row for row in get_artifacts(run_id) if row.kind != "metrics"] == []
    assert driver.calls_of("click") == []


def test_report_event_views_for_boundary_events() -> None:
    from app.report.builder import _EVENT_LABELS, _node_event_view

    detected = _node_event_view(
        {
            "event_type": "popup_detected",
            "raw": {
                "package": PERM,
                "rule_id": "allow-notification",
                "matched_text": "发送通知",
            },
            "ts": "2026-12-18T00:00:00+00:00",
        }
    )
    assert detected["label"] == "弹窗检测"
    assert "发送通知" in detected["text"]
    assert "allow-notification" in detected["text"]

    handled = _node_event_view(
        {
            "event_type": "popup_handled",
            "raw": {
                "rule_id": "allow-notification",
                "action": "click",
                "package_before": PERM,
                "package_after": GAME,
                "duration_ms": 120,
                "rule_handled_count": 1,
                "run_handled_count": 2,
            },
        }
    )
    assert handled["label"] == "弹窗处理"
    assert "click" in handled["text"] and PERM in handled["text"] and GAME in handled["text"]

    violation = _node_event_view(
        {
            "event_type": "boundary_violation",
            "raw": {
                "code": boundary.APP_ESCAPED,
                "reason": boundary.REASON_UNEXPECTED_PACKAGE,
                "package": LAUNCHER,
                "artifact_id": 9,
            },
        }
    )
    assert violation["label"] == "边界终止"
    assert boundary.APP_ESCAPED in violation["text"]
    assert "截图 #9" in violation["text"]
    assert _EVENT_LABELS["popup_detected"] == "弹窗检测"
