"""运行期非预期弹窗防护（Boundary Guard，契约 §3/§5/§9，v0.4.3）。

本模块包含：
- 纯规则匹配/文本收集/唯一目标解析/计数逻辑（不依赖 RunContext，便于单测）；
- 运行期探测/处置/验证编排（在引擎线程调用 resolve，可被 stop/pause 打断）；
- BoundaryState / BoundarySuspended / BoundaryFailure 等状态与异常载体。

mode=off 时所有入口直接返回，不增加设备调用、不发事件。
"""

from __future__ import annotations

import threading
from collections.abc import Iterator
from dataclasses import dataclass, field
from typing import Any

from ..android.resource_id import resource_id_matches

APP_ESCAPED = "APP_ESCAPED"
POPUP_UNHANDLED = "POPUP_UNHANDLED"

REASON_UNEXPECTED_PACKAGE = "unexpected_package"
REASON_NO_RULE_MATCHED = "no_rule_matched"
REASON_PROBE_FAILED = "probe_failed"
REASON_RULE_EXHAUSTED = "rule_exhausted"
REASON_RUN_LIMIT_EXCEEDED = "run_limit_exceeded"
REASON_TARGET_NOT_FOUND = "target_not_found"
REASON_TARGET_AMBIGUOUS = "target_ambiguous"
REASON_VERIFY_FAILED = "verify_failed"
REASON_TOO_MANY_SUSPENDS = "too_many_suspends"

# 固定内部常量（不暴露到 v1 设置）
POLL_THROTTLE_MS = 1000
VERIFY_TIMEOUT_MS = 2000
VERIFY_POLL_MS = 350
MAX_RERUNS_PER_STEP = 3


class BoundaryProbeError(Exception):
    """探测前台/层级失败（fail-closed）。"""


class BoundarySuspended(Exception):
    """尚未注入设备动作时被边界打断；引擎捕获后走 resolve 并重跑节点/when。"""

    def __init__(self, detection: BoundaryDetection | None = None) -> None:
        super().__init__("boundary suspended")
        self.detection = detection


@dataclass
class BoundaryFailure:
    code: str
    reason: str
    message: str
    package: str | None = None
    activity: str | None = None
    rule_id: str | None = None
    matched_text: str | None = None
    extra_details: dict[str, Any] = field(default_factory=dict)

    def details(self) -> dict[str, Any]:
        payload: dict[str, Any] = {"reason": self.reason}
        if self.package:
            payload["package"] = self.package
        if self.activity:
            payload["activity"] = self.activity
        if self.rule_id:
            payload["rule_id"] = self.rule_id
        if self.matched_text:
            payload["matched_text"] = self.matched_text
        payload.update(self.extra_details)
        return payload


class BoundaryStepFailure(Exception):
    """引擎内部异常载体：携带 BoundaryFailure，由外层统一收口。"""

    def __init__(self, failure: BoundaryFailure) -> None:
        super().__init__(failure.message)
        self.failure = failure


@dataclass
class BoundaryDetection:
    kind: str  # recovered | handle | violation
    code: str | None = None
    reason: str | None = None
    package: str = ""
    activity: str | None = None
    rule_id: str | None = None
    matched_text: str | None = None
    rule: Any = None
    action: dict[str, Any] | None = None
    in_app: bool = False


@dataclass
class ResolveOutcome:
    recovered: bool = False
    handled: bool = False
    failure: BoundaryFailure | None = None


class BoundaryState:
    """根上下文创建、子上下文共享的边界状态（配置/节流/计数/pending）。"""

    def __init__(self, config: Any = None) -> None:
        self.config = config
        self.lock = threading.RLock()
        self.last_probe_ms: float = 0.0
        self.rule_counts: dict[str, int] = {}
        self.handled_count: int = 0
        self.pending_observation: dict[str, Any] | None = None
        self.pending_signature: tuple[Any, ...] | None = None
        self.pending_event_emitted: bool = False

    @classmethod
    def from_settings(cls, boundary: Any) -> BoundaryState:
        return cls(boundary)

    @property
    def mode(self) -> str:
        return str(_field(self.config, "mode", "off") or "off")

    @property
    def enabled(self) -> bool:
        return self.mode != "off"


# ---------------------------------------------------------------- 字段访问（兼容 Pydantic 模型 / dict）
def _field(value: Any, name: str, default: Any = None) -> Any:
    if value is None:
        return default
    if isinstance(value, dict):
        return value.get(name, default)
    return getattr(value, name, default)


def _mode(config: Any) -> str:
    return str(_field(config, "mode", "off") or "off")


def _allowed_packages(config: Any) -> list[str]:
    raw = _field(config, "allowed_packages", []) or []
    return [str(item) for item in raw]


def _rules(config: Any) -> list[Any]:
    raw = _field(config, "rules", []) or []
    return list(raw)


def _max_handled(config: Any) -> int:
    try:
        return int(_field(config, "max_handled_per_run", 10) or 10)
    except (TypeError, ValueError):
        return 10


def rule_is_in_app(rule: Any, config: Any) -> bool:
    allowed = set(_allowed_packages(config))
    return any(str(pkg) in allowed for pkg in (_field(rule, "when_package", []) or []))


# ---------------------------------------------------------------- 纯规则 / 树工具
def iter_visible_nodes(tree: Any) -> Iterator[Any]:
    """遍历层级树（HierarchyNode 或 dict）；只产出 visible 不为 False 的节点。"""
    if tree is None:
        return
    if hasattr(tree, "iter_nodes"):
        for node in tree.iter_nodes():
            if _field(node, "visible", True) is not False:
                yield node
        return
    if isinstance(tree, dict):
        stack = [tree]
        while stack:
            node = stack.pop()
            if not isinstance(node, dict):
                continue
            if node.get("visible") is not False:
                yield node
            children = node.get("children")
            if isinstance(children, list):
                stack.extend(reversed(children))


def match_visible_text(tree: Any, needles: list[str]) -> str | None:
    """返回第一个命中的可见节点文本/描述（包含任一子串）；无命中返回 None。"""
    cleaned = [str(item) for item in needles if str(item)]
    if not cleaned or tree is None:
        return None
    for node in iter_visible_nodes(tree):
        text = str(_field(node, "text", "") or "")
        desc = str(_field(node, "content_desc", "") or "")
        for needle in cleaned:
            if needle in text:
                return text
            if needle in desc:
                return desc
    return None


def text_present(tree: Any, needles: list[str]) -> bool:
    return match_visible_text(tree, needles) is not None


def resolve_click_target(
    tree: Any,
    target: Any,
    screen_size: tuple[int, int] | None,
) -> tuple[dict[str, Any] | None, str | None]:
    """在同一棵树上唯一解析边界规则点击目标；返回 (action, error_reason)。"""
    by = str(_field(target, "by", "") or "")
    value = str(_field(target, "value", "") or "")
    matches: list[Any] = []
    for node in iter_visible_nodes(tree):
        if by == "text":
            matched = str(_field(node, "text", "") or "") == value
        elif by == "content_desc":
            matched = str(_field(node, "content_desc", "") or "") == value
        elif by == "resource_id":
            matched = resource_id_matches(str(_field(node, "resource_id", "") or ""), value)
        else:
            matched = False
        if matched:
            matches.append(node)
    if not matches:
        return None, REASON_TARGET_NOT_FOUND
    if len(matches) > 1:
        return None, REASON_TARGET_AMBIGUOUS
    node = matches[0]
    raw_bounds = _field(node, "bounds", None)
    if not isinstance(raw_bounds, (list, tuple)) or len(raw_bounds) != 4:
        return None, REASON_TARGET_NOT_FOUND
    try:
        x1, y1, x2, y2 = (int(part) for part in raw_bounds)
    except (TypeError, ValueError):
        return None, REASON_TARGET_NOT_FOUND
    if screen_size is None:
        return None, REASON_TARGET_NOT_FOUND
    width, height = screen_size
    if width <= 0 or height <= 0:
        return None, REASON_TARGET_NOT_FOUND
    if x2 <= x1 or y2 <= y1 or x1 < 0 or y1 < 0 or x2 > width or y2 > height:
        return None, REASON_TARGET_NOT_FOUND
    return {"type": "click", "x": (x1 + x2) // 2, "y": (y1 + y2) // 2}, None


# ---------------------------------------------------------------- 探测
def probe_foreground(driver: Any) -> dict[str, Any]:
    try:
        value = driver.current_app()
    except Exception as exc:  # noqa: BLE001 - 探测失败 fail-closed
        raise BoundaryProbeError(f"current_app failed: {exc}") from exc
    if not isinstance(value, dict):
        raise BoundaryProbeError("current_app returned invalid value")
    package = str(value.get("package") or "").strip()
    if not package:
        raise BoundaryProbeError("current_app returned empty package")
    activity = str(value.get("activity") or "").strip() or None
    return {"package": package, "activity": activity}


def probe_tree(driver: Any) -> Any:
    try:
        tree = driver.dump_hierarchy()
    except Exception as exc:  # noqa: BLE001
        raise BoundaryProbeError(f"dump_hierarchy failed: {exc}") from exc
    if tree is None:
        raise BoundaryProbeError("dump_hierarchy returned empty tree")
    return tree


def _screen_size(driver: Any) -> tuple[int, int] | None:
    try:
        info = driver.info()
        width = int(_field(info, "screen_width", 0) or 0)
        height = int(_field(info, "screen_height", 0) or 0)
    except Exception:  # noqa: BLE001 - 设备信息失败按探测失败处理
        return None
    if width <= 0 or height <= 0:
        return None
    return width, height


def _needs_tree(candidates: list[Any]) -> bool:
    for rule in candidates:
        if _field(rule, "when_text_any", []) or _field(_field(rule, "dismiss"), "type", "") == "click":
            return True
    return False


def _violation(
    code: str,
    reason: str,
    *,
    package: str = "",
    activity: str | None = None,
    rule_id: str | None = None,
    matched_text: str | None = None,
) -> BoundaryDetection:
    return BoundaryDetection(
        kind="violation",
        code=code,
        reason=reason,
        package=package,
        activity=activity,
        rule_id=rule_id,
        matched_text=matched_text,
    )


def detect(ctx: Any) -> BoundaryDetection:
    """按当前前台/层级判定：recovered（无异常）/ handle（可执行规则）/ violation。"""
    state: BoundaryState = ctx.boundary_state
    config = state.config
    mode = _mode(config)
    if mode == "off":
        return BoundaryDetection(kind="recovered")
    try:
        foreground = probe_foreground(ctx.driver)
    except BoundaryProbeError:
        return _violation(APP_ESCAPED, REASON_PROBE_FAILED)
    package = foreground["package"]
    activity = foreground.get("activity")
    allowed = _allowed_packages(config)
    allowed_set = set(allowed)

    if mode == "strict":
        if package in allowed_set:
            return BoundaryDetection(kind="recovered", package=package, activity=activity)
        return _violation(
            APP_ESCAPED,
            REASON_UNEXPECTED_PACKAGE,
            package=package,
            activity=activity,
        )

    # auto
    candidates = [rule for rule in _rules(config) if package in [str(p) for p in (_field(rule, "when_package", []) or [])]]
    if not candidates:
        if package in allowed_set:
            return BoundaryDetection(kind="recovered", package=package, activity=activity)
        return _violation(
            APP_ESCAPED,
            REASON_NO_RULE_MATCHED,
            package=package,
            activity=activity,
        )

    tree: Any = None
    if _needs_tree(candidates):
        try:
            tree = probe_tree(ctx.driver)
        except BoundaryProbeError:
            return _violation(
                APP_ESCAPED,
                REASON_PROBE_FAILED,
                package=package,
                activity=activity,
            )

    matched: list[tuple[Any, str | None]] = []
    for rule in candidates:
        needles = [str(item) for item in (_field(rule, "when_text_any", []) or [])]
        if needles:
            hit = match_visible_text(tree, needles)
            if hit is None:
                continue
            matched.append((rule, hit))
        else:
            matched.append((rule, None))

    if not matched:
        if package in allowed_set:
            return BoundaryDetection(kind="recovered", package=package, activity=activity)
        return _violation(
            APP_ESCAPED,
            REASON_NO_RULE_MATCHED,
            package=package,
            activity=activity,
        )

    first_rule, first_text = matched[0]
    with state.lock:
        handled_count = int(state.handled_count)
    if handled_count >= _max_handled(config):
        return _violation(
            POPUP_UNHANDLED,
            REASON_RUN_LIMIT_EXCEEDED,
            package=package,
            activity=activity,
            rule_id=str(_field(first_rule, "id", "") or "") or None,
            matched_text=first_text,
        )

    blockers: list[tuple[str, Any, str | None]] = []
    selected: tuple[Any, str | None, dict[str, Any]] | None = None
    screen: tuple[int, int] | None = None
    screen_loaded = False
    for rule, hit in matched:
        rule_id = str(_field(rule, "id", "") or "")
        with state.lock:
            rule_handled = int(state.rule_counts.get(rule_id, 0))
        max_per_run = int(_field(rule, "max_per_run", 1) or 1)
        if rule_handled >= max_per_run:
            blockers.append((REASON_RULE_EXHAUSTED, rule, hit))
            continue
        dismiss = _field(rule, "dismiss")
        dismiss_type = str(_field(dismiss, "type", "") or "")
        if dismiss_type == "key":
            selected = (rule, hit, {"type": "key", "key": str(_field(dismiss, "key", "back") or "back")})
            break
        if dismiss_type == "click":
            if not screen_loaded:
                screen = _screen_size(ctx.driver)
                screen_loaded = True
            if screen is None:
                return _violation(
                    APP_ESCAPED,
                    REASON_PROBE_FAILED,
                    package=package,
                    activity=activity,
                    rule_id=rule_id or None,
                    matched_text=hit,
                )
            action, error_reason = resolve_click_target(tree, _field(dismiss, "target"), screen)
            if error_reason is not None or action is None:
                blockers.append((error_reason or REASON_TARGET_NOT_FOUND, rule, hit))
                continue
            selected = (rule, hit, action)
            break
        blockers.append((REASON_TARGET_NOT_FOUND, rule, hit))

    if selected is None:
        if blockers:
            reason, rule, hit = blockers[0]
            return _violation(
                POPUP_UNHANDLED,
                reason,
                package=package,
                activity=activity,
                rule_id=str(_field(rule, "id", "") or "") or None,
                matched_text=hit,
            )
        return _violation(
            POPUP_UNHANDLED,
            REASON_RULE_EXHAUSTED,
            package=package,
            activity=activity,
            rule_id=str(_field(first_rule, "id", "") or "") or None,
            matched_text=first_text,
        )

    rule, hit, action = selected
    return BoundaryDetection(
        kind="handle",
        package=package,
        activity=activity,
        rule_id=str(_field(rule, "id", "") or ""),
        matched_text=hit,
        rule=rule,
        action=action,
        in_app=rule_is_in_app(rule, config),
    )


# ---------------------------------------------------------------- 事件 / pending
def _signature(detection: BoundaryDetection) -> tuple[Any, ...]:
    return (detection.package, detection.activity, detection.rule_id, detection.matched_text)


def _detected_payload(ctx: Any, detection: BoundaryDetection) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "step_id": ctx.current_step_id,
        "node_address": ctx.current_node_address,
        "package": detection.package,
        "activity": detection.activity,
        "rule_id": detection.rule_id,
    }
    if detection.matched_text is not None:
        payload["matched_text"] = detection.matched_text
    return payload


def clear_pending(ctx: Any) -> None:
    state: BoundaryState = ctx.boundary_state
    with state.lock:
        state.pending_observation = None
        state.pending_signature = None
        state.pending_event_emitted = False


def emit_detected(ctx: Any, detection: BoundaryDetection) -> None:
    """发 popup_detected（pending 阶段同签名已发过则复用，不重复发）。"""
    if detection.kind == "recovered":
        return
    state: BoundaryState = ctx.boundary_state
    signature = _signature(detection)
    payload = _detected_payload(ctx, detection)
    with state.lock:
        reuse = state.pending_signature == signature and state.pending_event_emitted
        if not reuse:
            state.pending_signature = signature
            state.pending_event_emitted = True
            state.pending_observation = dict(payload)
    if not reuse:
        ctx.emit("popup_detected", payload)


def record_pending(ctx: Any, detection: BoundaryDetection) -> None:
    """已注入设备动作后检测到异常：只记录（并发一次 popup_detected），不打断当前节点。"""
    emit_detected(ctx, detection)


# ---------------------------------------------------------------- 处置
def _interrupt(ctx: Any) -> None:
    from .context import ParentStepCancelled, RunStopped  # 局部导入避免循环依赖

    ctx.wait_if_paused()
    if ctx.should_stop():
        raise RunStopped("stop requested during boundary handling")
    if ctx.cancelled_by_ancestor():
        raise ParentStepCancelled("parent step cancelled during boundary handling")
    ctx.check_total_timeout()


def _failure(
    code: str,
    reason: str,
    message: str,
    detection: BoundaryDetection | None = None,
    *,
    extra: dict[str, Any] | None = None,
) -> BoundaryFailure:
    return BoundaryFailure(
        code=code,
        reason=reason,
        message=message,
        package=(detection.package if detection and detection.package else None),
        activity=(detection.activity if detection else None),
        rule_id=(detection.rule_id if detection else None),
        matched_text=(detection.matched_text if detection else None),
        extra_details=dict(extra or {}),
    )


def too_many_suspends_failure(detection: BoundaryDetection | None) -> BoundaryFailure:
    return _failure(
        POPUP_UNHANDLED,
        REASON_TOO_MANY_SUSPENDS,
        "boundary handling exceeded max reruns per step",
        detection,
    )


def resolve(ctx: Any, step: Any, index: int) -> ResolveOutcome:
    """在引擎线程（节点超时之外）执行边界处置：恢复/关闭验证/失败。"""
    state: BoundaryState = ctx.boundary_state
    config = state.config
    detection = detect(ctx)
    if detection.kind == "recovered":
        clear_pending(ctx)
        return ResolveOutcome(recovered=True)

    emit_detected(ctx, detection)

    if detection.kind == "violation":
        clear_pending(ctx)
        code = detection.code or APP_ESCAPED
        reason = detection.reason or REASON_PROBE_FAILED
        message = (
            f"foreground package escaped boundary: {detection.package or '<unknown>'}"
            if code == APP_ESCAPED
            else f"popup unhandled ({reason}): {detection.package or '<unknown>'}"
        )
        return ResolveOutcome(failure=_failure(code, reason, message, detection))

    rule = detection.rule
    rule_id = detection.rule_id or str(_field(rule, "id", "") or "")
    action = detection.action or {}
    package_before = detection.package
    allowed_set = set(_allowed_packages(config))

    try:
        _interrupt(ctx)
        started_active = ctx.active_elapsed_ms()
        try:
            if action.get("type") == "click":
                ctx.driver.click(int(action["x"]), int(action["y"]))
            elif action.get("type") == "key":
                ctx.driver.key(str(action.get("key") or "back"))
            else:
                raise ValueError(f"unsupported boundary action: {action}")
        except Exception as exc:  # noqa: BLE001 - 动作失败按 verify_failed 终止，不重试
            clear_pending(ctx)
            return ResolveOutcome(
                failure=_failure(
                    POPUP_UNHANDLED,
                    REASON_VERIFY_FAILED,
                    f"boundary dismiss action failed: {type(exc).__name__}: {exc}",
                    detection,
                    extra={"cause": {"type": type(exc).__name__, "message": str(exc)}},
                )
            )

        verify_started = ctx.active_elapsed_ms()
        last_package = package_before
        last_activity = detection.activity
        while True:
            _interrupt(ctx)
            try:
                foreground = probe_foreground(ctx.driver)
                package_after = foreground["package"]
                activity_after = foreground.get("activity")
                last_package, last_activity = package_after, activity_after
                verified = package_after in allowed_set
                if verified and detection.in_app:
                    tree = probe_tree(ctx.driver)
                    needles = [str(item) for item in (_field(rule, "when_text_any", []) or [])]
                    if needles and text_present(tree, needles):
                        verified = False
            except BoundaryProbeError as exc:
                clear_pending(ctx)
                return ResolveOutcome(
                    failure=_failure(
                        POPUP_UNHANDLED,
                        REASON_PROBE_FAILED,
                        f"boundary verification probe failed: {exc}",
                        detection,
                        extra={"cause": {"type": type(exc).__name__, "message": str(exc)}},
                    )
                )
            if verified:
                with state.lock:
                    rule_count = int(state.rule_counts.get(rule_id, 0)) + 1
                    state.rule_counts[rule_id] = rule_count
                    state.handled_count = int(state.handled_count) + 1
                    run_count = int(state.handled_count)
                    state.pending_observation = None
                    state.pending_signature = None
                    state.pending_event_emitted = False
                duration_ms = max(0, int(ctx.active_elapsed_ms()) - started_active)
                ctx.emit(
                    "popup_handled",
                    {
                        "step_id": ctx.current_step_id,
                        "node_address": ctx.current_node_address,
                        "rule_id": rule_id,
                        "package_before": package_before,
                        "package_after": package_after,
                        "activity_after": activity_after,
                        "action": action.get("type"),
                        "duration_ms": duration_ms,
                        "rule_handled_count": rule_count,
                        "run_handled_count": run_count,
                    },
                )
                return ResolveOutcome(handled=True)

            elapsed = int(ctx.active_elapsed_ms()) - verify_started
            if elapsed >= VERIFY_TIMEOUT_MS:
                clear_pending(ctx)
                return ResolveOutcome(
                    failure=_failure(
                        POPUP_UNHANDLED,
                        REASON_VERIFY_FAILED,
                        f"boundary dismiss did not verify within {VERIFY_TIMEOUT_MS} ms "
                        f"(package={last_package})",
                        detection,
                        extra={"package_after": last_package, "activity_after": last_activity},
                    )
                )
            ctx.sleep_interruptible(min(VERIFY_POLL_MS, VERIFY_TIMEOUT_MS - elapsed))
    except Exception:
        # stop/parent cancel/total timeout 等异常向上抛；清理 pending 不影响终态。
        raise
