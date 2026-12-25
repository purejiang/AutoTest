"""运行上下文（契约 §3/§5/§9）。

RunContext 由引擎为一次运行创建；`sub_script` 通过 `child()` 派生共享同一 driver / 事件总线 /
三环度量的子上下文。所有方法在引擎线程或节点执行线程调用，需线程安全。
"""

from __future__ import annotations

import re
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from .. import config
from ..artifacts import artifact_row, safe_artifact_name
from ..db import session_scope
from ..events import RunEventBus
from ..logs import logger
from ..models import now_iso
from ..schemas import ScriptData
from . import boundary

if TYPE_CHECKING:
    from ..android.driver import Driver
    from .controls import Control

MAX_SUB_DEPTH = 5

_VAR_RE = re.compile(r"\{\{\s*([A-Za-z0-9_.\-]+)\s*\}\}")


# ---------------------------------------------------------------- 异常
class RunStopped(Exception):
    """stop 请求触发：引擎结束运行，最终状态 stopped。"""


class ParentStepCancelled(Exception):
    """父 sub_script 节点已超时/被强切：子上下文应立刻退出，不再写子步骤结果。

    不继承 RunStopped/RunFailed：父级已经放弃这个 worker，子级不需要生成 summary，
    也不应把取消当成一次普通步骤失败继续记录。
    """


class StepTimeout(Exception):
    """节点超出 timeout_ms。"""


class StepAbandoned(StepTimeout):
    """节点已超时且执行线程在短收尾窗口内仍未退出。

    此时不能立即重试：旧线程还握着一个未返回的设备调用，重试会让同一节点产生
    两个并发执行（迟到的点击/滑动）。引擎仍按 STEP_TIMEOUT 记录错误。
    """


class NonRetryableError(Exception):
    """不参与 retry 的错误（断言失败、脚本/配置错误）。"""


class RunFailed(Exception):
    """运行级失败（on_fail=abort 或保护环触发）。"""

    def __init__(
        self,
        code: str,
        message: str,
        step_id: str | None = None,
        details: Any = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.step_id = step_id
        self.error: dict[str, Any] = {"code": code, "message": message}
        if step_id is not None:
            self.error["step_id"] = step_id
        if details is not None:
            self.error["details"] = details


class BudgetExceeded(RunFailed):
    def __init__(self, max_steps: int) -> None:
        super().__init__("MAX_STEPS_EXCEEDED", f"step budget exceeded (max_steps={max_steps})")


class TotalTimeout(RunFailed):
    def __init__(self, max_total_ms: int) -> None:
        super().__init__("TOTAL_TIMEOUT", f"run exceeded max total active time ({max_total_ms} ms)")


PROTECTION_ERROR_CODES: frozenset[str] = frozenset(
    {
        "TOTAL_TIMEOUT",
        "MAX_STEPS_EXCEEDED",
        "APP_ESCAPED",
        "POPUP_UNHANDLED",
    }
)


class StepAttempt:
    """一次节点尝试的取消令牌。

    引擎在节点超时 / stop 强切时置位；执行线程在下一个检查点（定位轮询、注入前）
    看到后立即放弃，避免超时后继续向设备注入迟到的点击/滑动。
    """

    __slots__ = ("cancelled",)

    def __init__(self) -> None:
        self.cancelled = threading.Event()


# ---------------------------------------------------------------- 脚本快照
@dataclass
class RunSnapshot:
    """运行期脚本快照：原始 data + 解析后的 ScriptData。"""

    raw: dict[str, Any]
    parsed: ScriptData
    script_id: str | None = None

    @classmethod
    def from_data(cls, data: dict[str, Any], script_id: str | None = None) -> RunSnapshot:
        parsed = ScriptData.model_validate(data)
        return cls(raw=dict(data), parsed=parsed, script_id=script_id)

    @property
    def name(self) -> str:
        return self.parsed.name

    @property
    def variables(self) -> dict[str, str]:
        return dict(self.parsed.variables)

    @property
    def settings(self) -> Any:
        return self.parsed.settings

    @property
    def steps(self) -> list[Any]:
        return list(self.parsed.steps)


def default_limits() -> dict[str, Any]:
    """从三级配置取三环参数；引擎启动时冻结一份传给 RunContext。"""
    grace = config.get("engine.pause_abandon_grace_s", 5)
    return {
        "max_total_ms": int(config.get("engine.max_total_ms", 1800_000) or 0),
        "max_steps": int(config.get("engine.max_steps", 2000) or 0),
        "poll_interval_ms": int(config.get("engine.poll_interval_ms", 350) or 350),
        "default_timeout_ms": int(config.get("engine.default_timeout_ms", 8000) or 8000),
        "step_min_timeout_ms": int(config.get("engine.step_min_timeout_ms", 100) or 100),
        "step_max_timeout_ms": min(int(config.get("engine.step_max_timeout_ms", 600_000) or 600_000), 600_000),
        "screenshot_timeout_ms": int(config.get("engine.screenshot_timeout_ms", 60_000) or 60_000),
        "failure_screenshot_timeout_ms": int(
            config.get("engine.failure_screenshot_timeout_ms", 5_000) or 5_000
        ),
        "stop_grace_s": 5.0 if grace is None else float(grace),
    }


class _SharedState:
    """root 上下文持有；子脚本上下文共享活跃时长/步骤预算/截图序号。"""

    def __init__(self, limits: dict[str, Any]) -> None:
        self.limits: dict[str, Any] = dict(limits)
        self.lock = threading.Lock()
        self.budget_used = 0
        self.started = time.monotonic()
        self.paused_total = 0.0
        self.paused_since: float | None = None
        self.screenshot_seq = 0


class RunContext:
    """一次运行的执行上下文。"""

    def __init__(
        self,
        run_id: int,
        driver: Driver,
        script: RunSnapshot | dict[str, Any],
        variables: dict[str, str] | None = None,
        depth: int = 0,
        controls: Control | None = None,
        limits: dict[str, Any] | None = None,
        parent: RunContext | None = None,
    ) -> None:
        self.run_id = int(run_id)
        self.driver = driver
        if isinstance(script, RunSnapshot):
            self.script = script
        else:
            self.script = RunSnapshot.from_data(script)
        self.depth = int(depth)
        self.controls = controls
        self.parent = parent
        if parent is not None:
            self._shared = parent._shared
            self.debug = parent.debug
            self.on_pause = parent.on_pause
        else:
            self._shared = _SharedState(limits or default_limits())
            self.debug = {}
            self.on_pause: Callable[[bool], None] | None = None
        self.step_index = 0
        self.current_step_id: str | None = None
        # 运行内层级地址前缀：root 为空，子上下文为“调用节点地址-”。
        self._address_prefix: str = ""
        self.current_node_address: str | None = None
        self.step_timeout_ms: int | None = None
        # 边界防护：根上下文创建共享 state（配置取根脚本），子上下文复用；attempt_mutated 仅本节点有效。
        if parent is not None:
            self.boundary_state = parent.boundary_state
        else:
            self.boundary_state = boundary.BoundaryState.from_settings(
                getattr(self.script.parsed.settings, "boundary", None)
            )
        self.attempt_mutated = False
        # 节点超时按「活跃时长」计（暂停时间不计入），与引擎 watchdog / 总超时口径一致。
        self._step_started_active_ms: int | None = None
        # 节点级取消：thread-local 保存"本线程正在执行的那次 attempt"，
        # 引擎线程置位后，旧 worker 即使下一次 attempt 已开始也仍能看到自己的取消。
        self._attempt_local = threading.local()
        self._active_attempt: StepAttempt | None = None
        self._step_cancel = threading.Event()
        # sub_script 子上下文继承父上下文的当前节点取消信号：
        # 父节点超时后，子脚本正在跑的节点/轮询也必须停止。
        self._inherited_cancel: threading.Event | None = (
            parent._step_cancel if parent is not None else None
        )

        # 变量只沿 sub_script 节点的显式映射传递：不合并父上下文，避免“父脚本有值
        # 子脚本就能直接 {{name}}”的隐式透传。子脚本自己的 variables 仍是默认值，
        # 节点显式映射优先级最高。
        merged: dict[str, str] = {}
        merged.update({str(k): v for k, v in (self.script.parsed.variables or {}).items()})
        merged.update({str(k): v for k, v in (variables or {}).items()})
        # 变量值本身也允许引用其他变量（全局/运行参数常写成 {{base}} 这种）。
        # 节点字段插值仍保持单遍，避免把用户文本里的 {{...}} 无限展开。
        self.variables: dict[str, str] = self._resolve_variable_values(merged)

    def _resolve_variable_values(self, raw: dict[str, str]) -> dict[str, str]:
        """解析变量值里的 ``{{other}}``；未知/循环引用保留字面量并告警。

        只在运行开始时做一次递归解析，节点字段插值仍由 ``interpolate`` 单遍完成。
        这样 ``globals.full = "{{user}}/x"`` 可以引用同一次运行里的脚本变量/其他覆盖。
        """
        resolved: dict[str, str] = {}
        resolving: set[str] = set()
        warned: set[str] = set()

        def warn(kind: str, name: str, detail: str) -> None:
            if name in warned:
                return
            warned.add(name)
            logger.warning("variable %s %s %s", name, kind, detail)

        def resolve(name: str) -> str:
            if name in resolved:
                return resolved[name]
            if name in resolving:
                warn("cycle", name, "detected; keeping literal reference")
                return "{{" + name + "}}"
            if name not in raw:
                warn("unknown", name, "referenced by another variable")
                return "{{" + name + "}}"
            resolving.add(name)
            try:
                value = str(raw[name])
                out = _VAR_RE.sub(
                    lambda match: resolve(match.group(1)),
                    value,
                )
            finally:
                resolving.remove(name)
            resolved[name] = out
            return out

        for key in raw:
            resolve(key)
        return {key: resolved[key] for key in raw}

    # ------------------------------------------------------------ 基本信息
    @property
    def limits(self) -> dict[str, Any]:
        return self._shared.limits

    @property
    def poll_interval_ms(self) -> int:
        return int(self.limits.get("poll_interval_ms", 350))

    @property
    def stop_grace_s(self) -> float:
        return float(self.limits.get("stop_grace_s", 5.0))

    def child(self, script: RunSnapshot, variables: dict[str, str] | None = None) -> RunContext:
        """派生 sub_script 子上下文（共享 driver/控制表/三环度量）。"""
        child = RunContext(
            run_id=self.run_id,
            driver=self.driver,
            script=script,
            variables=variables,
            depth=self.depth + 1,
            controls=self.controls,
            limits=self.limits,
            parent=self,
        )
        child.on_pause = self.on_pause
        child.debug = self.debug
        child._address_prefix = (
            f"{self.current_node_address}-" if self.current_node_address else ""
        )
        return child

    def node_address(self, index: int) -> str:
        """运行内 1-based 层级地址：root 为 ``1``，子节点为 ``父地址-本地序号``。"""
        return f"{self._address_prefix}{int(index) + 1}"

    def node_path(self) -> list[str]:
        """当前执行节点从 root 起的 sub_script 节点 id 链（root 节点为 ``[id]``）。

        节点 id 只在单个脚本内唯一；把完整链路写进 step 归属信息后，前端/报告才能
        区分不同脚本里的同名节点，不会把子节点挂到别的脚本的同名父节点下。
        """
        path: list[str] = []
        ctx: RunContext | None = self
        while ctx is not None:
            if ctx.current_step_id:
                path.append(str(ctx.current_step_id))
            ctx = ctx.parent
        path.reverse()
        return path

    # ------------------------------------------------------------ 事件
    def emit(self, type: str, payload: dict[str, Any] | None = None) -> int:
        """事件是旁路：落库/广播失败不能反过来让节点失败。"""
        try:
            return RunEventBus.emit(self.run_id, type, payload or {})
        except Exception:  # noqa: BLE001 - 事件总线故障不能污染执行结果
            logger.exception("failed to emit %s for run %s", type, self.run_id)
            return 0

    # ------------------------------------------------------------ 停止 / 暂停
    def should_stop(self) -> bool:
        return self.controls is not None and self.controls.stop_event.is_set()

    def step_expired(self) -> bool:
        """节点是否超时（暂停时长不计入；由 run 级共享的 paused_total 统一计算）。"""
        if self._step_started_active_ms is None or self.step_timeout_ms is None:
            return False
        return self.active_elapsed_ms() - self._step_started_active_ms >= self.step_timeout_ms

    def abort_requested(self) -> bool:
        """传给 selectors 的 should_abort：stop / 节点超时 / 引擎强切都尽快打断轮询。"""
        return self.should_stop() or self.step_expired() or self.step_cancelled()

    def cancelled_by_ancestor(self) -> bool:
        """任一祖先 sub_script 节点超时/被强切。

        不能只看直接父级：3/4 层嵌套时最外层取消必须让最内层也退出，否则父 run 已经
        结束、子线程还在继续写 StepResult/事件。
        """
        ctx: RunContext | None = self.parent
        while ctx is not None:
            if ctx._step_cancel.is_set():
                return True
            ctx = ctx.parent
        return False

    def step_cancelled(self) -> bool:
        """本次节点尝试是否已被引擎取消（超时/stop 强切），或任一祖先已取消。"""
        token = getattr(self._attempt_local, "token", None)
        if token is not None and token.cancelled.is_set():
            return True
        if self._step_cancel.is_set():
            return True
        if self._inherited_cancel is not None and self._inherited_cancel.is_set():
            return True
        return self.cancelled_by_ancestor()

    def bind_attempt(self, attempt: StepAttempt) -> None:
        """节点执行线程启动时绑定本次 attempt 的取消令牌（thread-local）。"""
        self._attempt_local.token = attempt

    def unbind_attempt(self) -> None:
        self._attempt_local.token = None

    def begin_step(self, timeout_ms: int, attempt: StepAttempt | None = None) -> StepAttempt:
        self._step_cancel.clear()
        self.step_timeout_ms = int(timeout_ms)
        self._step_started_active_ms = self.active_elapsed_ms()
        self._active_attempt = attempt or StepAttempt()
        self.attempt_mutated = False
        return self._active_attempt

    def cancel_step(self) -> None:
        """引擎线程调用：取消当前节点执行（不改变 run 状态）。"""
        self._step_cancel.set()
        attempt = self._active_attempt
        if attempt is not None:
            attempt.cancelled.set()

    def end_step(self) -> None:
        self.step_timeout_ms = None
        self._step_started_active_ms = None
        self._active_attempt = None
        self.attempt_mutated = False

    def ensure_actionable(self) -> None:
        """注入设备前的最后一道检查：stop / 父级取消 / 超时 / 强切后不再产生新动作。"""
        if self.should_stop():
            raise RunStopped("stop requested")
        if self.cancelled_by_ancestor():
            raise ParentStepCancelled("parent step cancelled")
        if self.step_cancelled() or self.step_expired():
            raise StepTimeout("step cancelled before action")

    # ------------------------------------------------------------ 运行边界闸门
    def reset_mutation_flag(self) -> None:
        self.attempt_mutated = False

    def mark_mutated(self) -> None:
        """首次真正注入设备动作前置位：此后本节点不再因边界异常被截断重跑。"""
        self.attempt_mutated = True

    def _boundary_gate(self, *, force: bool = True) -> None:
        state = self.boundary_state
        if not state.enabled:
            return
        if not force:
            with state.lock:
                if time.monotonic() * 1000.0 - state.last_probe_ms < boundary.POLL_THROTTLE_MS:
                    return
        detection = boundary.detect(self)
        with state.lock:
            state.last_probe_ms = time.monotonic() * 1000.0
        if detection.kind == "recovered":
            boundary.clear_pending(self)
            return
        if not self.attempt_mutated:
            raise boundary.BoundarySuspended(detection)
        boundary.record_pending(self, detection)

    def before_mutation(self) -> None:
        """注入设备动作前的闸门：原有 stop/超时检查 + 每次边界探测（不节流）+ 探测后复查。"""
        self.ensure_actionable()
        if not self.boundary_state.enabled:
            return
        self._boundary_gate(force=True)
        self.ensure_actionable()

    def before_read(self) -> None:
        """读动作（wait until / assert / screenshot）开始前的只读评估。"""
        self.ensure_actionable()
        if not self.boundary_state.enabled:
            return
        self._boundary_gate(force=True)
        self.ensure_actionable()

    def boundary_tick(self) -> None:
        """轮询节拍：mode=off 零开销；enabled 时按 1000ms 节流（pending 时立即探测）。"""
        if not self.boundary_state.enabled:
            return
        self.ensure_actionable()
        state = self.boundary_state
        with state.lock:
            pending = state.pending_observation is not None
            now_ms = time.monotonic() * 1000.0
            if not pending and (now_ms - state.last_probe_ms) < boundary.POLL_THROTTLE_MS:
                return
        self._boundary_gate(force=True)

    def wait_if_paused(self) -> None:
        """暂停在引擎循环内阻塞（250ms 轮询以响应 stop）；由第一个观察者宣布进入/离开。"""
        control = self.controls
        if control is None or control.pause_event.is_set():
            return
        from .controls import begin_pause_wait, end_pause_wait

        if begin_pause_wait(control):
            self.mark_pause_started()
            self._notify_pause(True)
        try:
            while not control.pause_event.is_set():
                if control.stop_event.is_set():
                    raise RunStopped("stop requested while paused")
                if self.cancelled_by_ancestor():
                    raise ParentStepCancelled("parent step cancelled while paused")
                control.pause_event.wait(0.25)
            if control.stop_event.is_set():
                raise RunStopped("stop requested while paused")
            if self.cancelled_by_ancestor():
                raise ParentStepCancelled("parent step cancelled while paused")
        finally:
            if end_pause_wait(control):
                self.mark_pause_ended()
                self._notify_pause(False)

    def raise_if_interrupted(self) -> None:
        """stop / 父级取消 / 当前节点取消或超时 / 总超时，统一抛对应异常。"""
        if self.should_stop():
            raise RunStopped("stop requested")
        if self.cancelled_by_ancestor():
            raise ParentStepCancelled("parent step cancelled")
        if self.step_timeout_ms is not None and (self.step_cancelled() or self.step_expired()):
            raise StepTimeout("step cancelled during wait")
        self.check_total_timeout()

    def _notify_pause(self, entered: bool) -> None:
        callback = self.on_pause
        if callback is None:
            return
        try:
            callback(entered)
        except Exception:  # 暂停回调不能打断运行
            logger.exception("pause listener failed run=%s", self.run_id)

    def sleep_interruptible(self, ms: int) -> None:
        """分片 ≤200ms 的可打断 sleep：stop/父级取消/节点取消/总超时都尽快退出。"""
        remaining = max(0, int(ms or 0))
        if remaining <= 0:
            self.raise_if_interrupted()
            return
        while remaining > 0:
            self.raise_if_interrupted()
            self.wait_if_paused()
            chunk = min(remaining, 200)
            if self.controls is not None:
                self.controls.stop_event.wait(chunk / 1000.0)
            else:
                time.sleep(chunk / 1000.0)
            remaining -= chunk
            self.raise_if_interrupted()

    # ------------------------------------------------------------ 三环度量
    def mark_pause_started(self) -> None:
        shared = self._shared
        with shared.lock:
            if shared.paused_since is None:
                shared.paused_since = time.monotonic()

    def mark_pause_ended(self) -> None:
        shared = self._shared
        with shared.lock:
            if shared.paused_since is not None:
                shared.paused_total += time.monotonic() - shared.paused_since
                shared.paused_since = None

    def active_elapsed_ms(self) -> int:
        """活跃时长（paused 不计入）。"""
        shared = self._shared
        with shared.lock:
            now = time.monotonic()
            elapsed = now - shared.started - shared.paused_total
            if shared.paused_since is not None:
                elapsed -= now - shared.paused_since
        return max(0, int(elapsed * 1000))

    def check_step_budget(self) -> int:
        """记录一次节点尝试（含 retry/goto 重跳）；超预算抛 BudgetExceeded。"""
        shared = self._shared
        with shared.lock:
            shared.budget_used += 1
            used = shared.budget_used
        max_steps = int(shared.limits.get("max_steps", 0) or 0)
        if max_steps > 0 and used > max_steps:
            raise BudgetExceeded(max_steps)
        return used

    def check_total_timeout(self) -> None:
        max_total_ms = int(self.limits.get("max_total_ms", 0) or 0)
        if max_total_ms > 0 and self.active_elapsed_ms() > max_total_ms:
            raise TotalTimeout(max_total_ms)

    # ------------------------------------------------------------ 变量插值
    def interpolate(self, text: Any) -> Any:
        """`{{var}}` 替换；未知变量保留原文并 emit log warn。"""
        if not isinstance(text, str):
            return text

        def _replace(match: re.Match[str]) -> str:
            name = match.group(1)
            if name in self.variables:
                return str(self.variables[name])
            self.emit(
                "log",
                {"level": "warn", "message": f"unknown variable: {name} (kept {match.group(0)})"},
            )
            return match.group(0)

        return _VAR_RE.sub(_replace, text)

    def interpolate_target(self, target: Any) -> Any:
        """插值 Target 的字符串字段（point 不动；pydantic / dict 都支持）。"""
        if target is None:
            return None
        if hasattr(target, "model_dump"):
            data = target.model_dump()
            if data.get("by") == "point":
                return target
            if data.get("value") is not None:
                return target.model_copy(update={"value": self.interpolate(data["value"])})
            return target
        if isinstance(target, dict):
            data = dict(target)
            if data.get("by") != "point" and data.get("value") is not None:
                data["value"] = self.interpolate(data["value"])
            return data
        return target

    # ------------------------------------------------------------ 截图产物
    def save_screenshot(
        self,
        name: str,
        step_result_id: int | None = None,
        *,
        force: bool = False,
        step_id: str | None = None,
        node_address: str | None = None,
        cancel_event: threading.Event | None = None,
        annotation: dict[str, Any] | None = None,
        meta: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """driver.screenshot() → artifacts/run_<id>/xxx.png + artifacts 行 + screenshot 事件。

        ``force=False`` 时，超时/停止后返回的迟到截图不落盘；``force=True`` 仅供引擎
        在节点失败后记录失败现场（此时 attempt 已取消）。失败现场线程会显式传
        ``step_id/node_address/cancel_event``，避免主循环进入下一节点后字段串台。

        ``annotation`` 为 ``annotate.marks_from_*`` 产出的标记描述（点击点/起终点连线），
        落盘前画到截图上——录制截图、节点截图、失败截图共用同一套标注。
        """
        if cancel_event is not None and cancel_event.is_set():
            raise StepTimeout("screenshot cancelled before capture")
        if not force:
            self.ensure_actionable()
        raw_name = str(name or "screenshot")
        address = self.current_node_address or "" if node_address is None else node_address
        step_id = self.current_step_id if step_id is None else step_id
        label = f"{address}_{raw_name}" if address else raw_name
        safe = safe_artifact_name(label, "screenshot")
        shared = self._shared
        with shared.lock:
            shared.screenshot_seq += 1
            shot_seq = shared.screenshot_seq
        run_dir = config.artifacts_dir() / f"run_{self.run_id}"
        run_dir.mkdir(parents=True, exist_ok=True)
        filename = f"{int(time.time() * 1000)}_{shot_seq}_{safe}.png"
        path = run_dir / filename

        raw = self.driver.screenshot()
        captured_at = now_iso()  # v0.5.1：拍摄时间（driver 返回后立即记录，UTC ISO ms）
        # 设备调用期间节点可能已超时/被停止，或失败现场线程已超时：迟到截图直接丢弃。
        if cancel_event is not None and cancel_event.is_set():
            raise StepTimeout("screenshot cancelled after capture")
        if not force:
            self.ensure_actionable()
        if not isinstance(raw, (bytes, bytearray)) or not bytes(raw).startswith(b"\x89PNG\r\n\x1a\n"):
            raise RuntimeError("invalid screenshot data returned by driver")
        data = bytes(raw)
        if cancel_event is not None and cancel_event.is_set():
            raise StepTimeout("screenshot cancelled before write")
        if annotation:
            from ..annotate import annotate_raster  # 局部导入：标注是可选的旁路能力

            data = annotate_raster(data, annotation)
        path.write_bytes(data)

        artifact_id: int | None = None
        try:
            with session_scope() as session:
                artifact = artifact_row(
                    run_id=self.run_id,
                    step_result_id=step_result_id,
                    kind="screenshot",
                    name=safe,
                    path=path,
                    size=len(data),
                    meta={
                        "step_id": step_id,
                        "node_address": address,
                        "captured_at": captured_at,
                        **({"annotated": True} if annotation else {}),
                        **dict(meta or {}),
                    },
                )
                session.add(artifact)
                session.flush()
                artifact_id = artifact.id
        except Exception:  # 产物落库失败不能打断运行
            logger.exception("failed to record artifact for run=%s path=%s", self.run_id, path)

        self.emit(
            "screenshot",
            {
                "artifact_id": artifact_id,
                "step_id": step_id,
                "node_address": address,
                "name": safe,
                "captured_at": captured_at,
            },
        )
        return {
            "artifact_id": artifact_id,
            "name": safe,
            "path": str(path),
            "size": len(data),
            "captured_at": captured_at,
        }
