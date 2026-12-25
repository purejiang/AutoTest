"""脚本/节点/目标 的 Pydantic 契约（契约 §3）。

本模块是后端内部唯一的脚本结构定义，前端对应 `frontend/src/types/api.ts`。
语义校验（id 唯一、goto 目标、sub_script 存在性）在 `validate_script()`。
"""

from __future__ import annotations

import re
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator

from .android.resource_id import canonical_resource_id
from .variables import find_variable_cycle, valid_variable_name

# ---------------------------------------------------------------- 基础


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class LooseModel(BaseModel):
    model_config = ConfigDict(extra="ignore")


STEP_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")

NodeType = Literal[
    "click",
    "long_click",
    "swipe",
    "drag",
    "input",
    "key",
    "wait",
    "app",
    "shell",
    "assert",
    "sub_script",
    "screenshot",
]
NODE_TYPES: tuple[str, ...] = (
    "click",
    "long_click",
    "swipe",
    "drag",
    "input",
    "key",
    "wait",
    "app",
    "shell",
    "assert",
    "sub_script",
    "screenshot",
)

TargetBy = Literal["text", "text_contains", "resource_id", "content_desc", "class_name", "xpath", "point"]


def _validate_source_screen(value: Any) -> list[int] | None:
    """源设备分辨率 `[width, height]`：只接受两个正整数，旧脚本可不带。"""
    if value is None:
        return None
    if not isinstance(value, (list, tuple)) or len(value) != 2:
        raise ValueError("source_screen must be [width, height]")
    width, height = value
    if isinstance(width, bool) or isinstance(height, bool):
        raise ValueError("source_screen must contain positive integers")
    try:
        width_i, height_i = int(width), int(height)
    except (TypeError, ValueError) as exc:
        raise ValueError("source_screen must contain positive integers") from exc
    if width_i <= 0 or height_i <= 0:
        raise ValueError("source_screen must contain positive integers")
    return [width_i, height_i]


class Target(StrictModel):
    by: TargetBy
    value: str | None = None
    index: int | None = Field(default=0, ge=0)
    x: int | None = None
    y: int | None = None
    # 录制/拾取时的设备分辨率；有它时 point 坐标在回放端按当前屏幕换算。
    source_screen: list[int] | None = None

    @field_validator("source_screen")
    @classmethod
    def _check_source_screen(cls, value: Any) -> list[int] | None:
        return _validate_source_screen(value)

    @model_validator(mode="before")
    @classmethod
    def _normalize_resource_id(cls, data: Any) -> Any:
        """resource_id 只保存本地 ID；兼容清理历史 exact 字段。"""
        if isinstance(data, dict):
            data = dict(data)
            data.pop("resource_id_match", None)
            if data.get("by") == "resource_id" and isinstance(data.get("value"), str):
                data["value"] = canonical_resource_id(data["value"])
        return data

    @model_validator(mode="after")
    def _check(self) -> Target:
        if self.by == "point":
            if self.x is None or self.y is None:
                raise ValueError("point target requires x and y")
            if self.x < 0 or self.y < 0:
                raise ValueError("point coordinates must be >= 0")
        else:
            if not self.value:
                raise ValueError(f"target by={self.by} requires value")
        return self


# ---------------------------------------------------------------- 条件（when）
# v0.2 条件树只有一个结构：when = {mode, timeout_ms, poll_interval_ms, condition}。
# condition 是带 type 判别字段的递归联合；v0.2 实现 target/app/time/group/not，
# variable/device 留给后续版本（新增 type 即可，不破坏现有脚本）。

CONDITION_MAX_DEPTH = 4
_CONDITION_TIME_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")


class TargetCondition(StrictModel):
    type: Literal["target"]
    target: Target
    state: Literal["visible", "gone"] = "visible"

    @model_validator(mode="after")
    def _check_target(self) -> TargetCondition:
        if self.target.by == "point":
            raise ValueError("point target cannot be used as a visibility condition")
        return self


class AppCondition(StrictModel):
    type: Literal["app"]
    package: str = Field(min_length=1)
    activity: str | None = None
    state: Literal["foreground", "background"] = "foreground"


class TimeCondition(StrictModel):
    type: Literal["time"]
    start: str  # HH:MM（宿主本地时区）
    end: str  # HH:MM；start > end 表示跨午夜
    days: list[Annotated[int, Field(ge=1, le=7)]] = Field(min_length=1, max_length=7)

    @model_validator(mode="after")
    def _check(self) -> TimeCondition:
        for field_name in ("start", "end"):
            if not _CONDITION_TIME_RE.match(getattr(self, field_name)):
                raise ValueError(f"{field_name} must be HH:MM")
        if len(set(self.days)) != len(self.days):
            raise ValueError("days must not contain duplicates")
        return self


class GroupCondition(StrictModel):
    type: Literal["group"]
    op: Literal["and", "or"]
    items: list[Condition] = Field(min_length=1, max_length=50)


class NotCondition(StrictModel):
    type: Literal["not"]
    item: Condition


Condition = Annotated[
    TargetCondition | AppCondition | TimeCondition | GroupCondition | NotCondition,
    Field(discriminator="type"),
]
GroupCondition.model_rebuild()
NotCondition.model_rebuild()


def _condition_field(condition: Any, name: str, default: Any = None) -> Any:
    if isinstance(condition, dict):
        return condition.get(name, default)
    return getattr(condition, name, default)


def condition_depth(condition: Any) -> int:
    """group/not 的嵌套层数（叶子=0）。"""
    kind = str(_condition_field(condition, "type", "") or "")
    if kind == "group":
        children = _condition_field(condition, "items", []) or []
        if not children:
            return 1
        return 1 + max(condition_depth(child) for child in children)
    if kind == "not":
        return 1 + condition_depth(_condition_field(condition, "item"))
    return 0


class When(StrictModel):
    mode: Literal["require", "optional"] = "require"
    timeout_ms: int = Field(default=3000, ge=0, le=600_000)
    poll_interval_ms: int = Field(default=350, ge=50, le=5_000)
    condition: Condition

    @model_validator(mode="after")
    def _check_depth(self) -> When:
        depth = condition_depth(self.condition)
        if depth > CONDITION_MAX_DEPTH:
            raise ValueError(
                f"condition nesting depth {depth} exceeds max {CONDITION_MAX_DEPTH}"
            )
        return self


class Retry(StrictModel):
    """重试策略：count 是额外重试次数（count=1 表示最多执行 2 次）。

    - 节点 ``retry=null``：继承脚本默认重试；``retry={count:0}``：显式不重试；
    - 脚本 ``settings.retry=null``：默认不重试；``count=0`` 没有独立语义，前端归一到 null。
    """

    count: int = Field(default=1, ge=0, le=20)
    interval_ms: int = Field(default=1000, ge=0, le=60_000)


class OnFail(StrictModel):
    action: Literal["abort", "continue", "goto"] = "abort"
    target_id: str | None = None

    @model_validator(mode="after")
    def _check(self) -> OnFail:
        if self.action == "goto" and not self.target_id:
            raise ValueError("on_fail.goto requires target_id")
        return self


# ---------------------------------------------------------------- 运行边界（v0.4.3）
class BoundaryClickTarget(StrictModel):
    """边界规则关闭动作的点击目标：只允许 text/resource_id/content_desc，index 必须为 0。"""

    by: Literal["text", "resource_id", "content_desc"]
    value: str = Field(min_length=1)
    index: int = Field(default=0, ge=0)

    @model_validator(mode="before")
    @classmethod
    def _normalize_resource_id(cls, data: Any) -> Any:
        if isinstance(data, dict):
            data = dict(data)
            if data.get("by") == "resource_id" and isinstance(data.get("value"), str):
                data["value"] = canonical_resource_id(data["value"])
        return data

    @model_validator(mode="after")
    def _check_index(self) -> BoundaryClickTarget:
        if self.index != 0:
            raise ValueError("boundary click target requires index=0")
        return self


class BoundaryClickDismiss(StrictModel):
    type: Literal["click"]
    target: BoundaryClickTarget


class BoundaryKeyDismiss(StrictModel):
    type: Literal["key"]
    key: Literal["back"]


BoundaryDismiss = Annotated[BoundaryClickDismiss | BoundaryKeyDismiss, Field(discriminator="type")]


class BoundaryRule(StrictModel):
    id: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]{1,64}$")
    when_package: list[str] = Field(min_length=1, max_length=20)
    when_text_any: list[str] = Field(default_factory=list, max_length=20)
    dismiss: BoundaryDismiss
    max_per_run: int = Field(default=1, ge=1, le=20)


class BoundarySettings(StrictModel):
    mode: Literal["off", "strict", "auto"] = "off"
    allowed_packages: list[str] = Field(default_factory=list, max_length=50)
    max_handled_per_run: int = Field(default=10, ge=1, le=100)
    rules: list[BoundaryRule] = Field(default_factory=list, max_length=50)


# ---------------------------------------------------------------- 12 类 params
KeyName = Literal[
    "back",
    "home",
    "recents",
    "enter",
    "delete",
    "volume_up",
    "volume_down",
    "power",
    "menu",
    "notification",
]


class ClickParams(StrictModel):
    target: Target


class LongClickParams(StrictModel):
    target: Target
    duration_ms: int = Field(default=800, ge=100, le=10_000)


class GestureSample(StrictModel):
    """录制轨迹采样点：x,y 设备像素，dt_ms 相对手势开始的毫秒偏移。"""

    x: int
    y: int
    dt_ms: int = Field(ge=0, le=60_000)


class _FromToParams(StrictModel):
    from_: Target = Field(alias="from")
    to: Target
    duration_ms: int = Field(default=300, ge=50, le=10_000)
    # 录制轨迹（可选）：有则按真实轨迹回放（弧形/变速滑动与录制一致），无则两点直线 swipe
    path: list[GestureSample] | None = None
    # 轨迹采样点的源设备分辨率；from/to 各自的 Target 也有 source_screen。
    source_screen: list[int] | None = None
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    @field_validator("source_screen")
    @classmethod
    def _check_source_screen(cls, value: Any) -> list[int] | None:
        return _validate_source_screen(value)


class SwipeParams(_FromToParams):
    duration_ms: int = Field(default=300, ge=50, le=10_000)


class DragParams(_FromToParams):
    duration_ms: int = Field(default=1000, ge=100, le=10_000)


class InputParams(StrictModel):
    text: str
    target: Target | None = None
    clear_first: bool = False
    # 输入完收起输入法：横屏/游戏内 IME 会盖住下面的按钮，点击会落到键盘上导致提交无效。
    hide_keyboard: bool = False


class KeyParams(StrictModel):
    key: KeyName | None = None
    keycode: int | None = None

    @model_validator(mode="after")
    def _check(self) -> KeyParams:
        if self.key is None and self.keycode is None:
            raise ValueError("key or keycode required")
        return self


class WaitParams(StrictModel):
    mode: Literal["sleep", "until"] = "sleep"
    ms: int | None = Field(default=None, ge=0, le=600_000)
    target: Target | None = None
    state: Literal["visible", "gone"] = "visible"
    timeout_ms: int = Field(default=5000, ge=100, le=600_000)
    interval_ms: int = Field(default=350, ge=100, le=5000)

    @model_validator(mode="after")
    def _check(self) -> WaitParams:
        if self.mode == "sleep":
            if self.ms is None:
                raise ValueError("sleep wait requires ms")
        elif self.target is None:
            raise ValueError("until wait requires target")
        return self


class AppParams(StrictModel):
    action: Literal["launch", "stop", "clear", "restart", "grant"]
    package: str | None = None
    activity: str | None = None


class ShellParams(StrictModel):
    command: str = Field(min_length=1)
    timeout_ms: int = Field(default=10_000, ge=100, le=600_000)
    check_exit_code: bool = True


class AssertParams(StrictModel):
    kind: Literal["exists", "not_exists", "text_contains", "foreground"]
    target: Target | None = None
    value: str | None = None

    @model_validator(mode="after")
    def _check(self) -> AssertParams:
        if self.kind in ("exists", "not_exists", "text_contains") and self.target is None:
            raise ValueError(f"assert kind={self.kind} requires target")
        if self.kind in ("text_contains", "foreground") and not self.value:
            raise ValueError(f"assert kind={self.kind} requires value")
        return self


class SubScriptParams(StrictModel):
    script_id: str
    variables: dict[str, str] = Field(default_factory=dict)


class ScreenshotParams(StrictModel):
    name: str | None = None


# ---------------------------------------------------------------- 节点联合


class _StepBase(StrictModel):
    id: str = Field(min_length=1, max_length=64)
    name: str = ""
    description: str = ""
    enabled: bool = True
    when: When | None = None
    timeout_ms: int | None = Field(default=None, ge=100, le=600_000)
    delay_before_ms: int = Field(default=0, ge=0, le=600_000)
    delay_after_ms: int = Field(default=0, ge=0, le=600_000)
    retry: Retry | None = None
    on_fail: OnFail | None = None
    screenshot_on_fail: bool = True
    rerun_safety: Literal["safe", "destructive", "stateful"] = "safe"
    tags: list[str] = Field(default_factory=list)

    @model_validator(mode="after")
    def _check_id(self) -> _StepBase:
        if not STEP_ID_RE.match(self.id):
            raise ValueError("step id must match [A-Za-z0-9_-]{1,64}")
        return self


class ClickStep(_StepBase):
    type: Literal["click"]
    params: ClickParams


class LongClickStep(_StepBase):
    type: Literal["long_click"]
    params: LongClickParams


class SwipeStep(_StepBase):
    type: Literal["swipe"]
    params: SwipeParams


class DragStep(_StepBase):
    type: Literal["drag"]
    params: DragParams


class InputStep(_StepBase):
    type: Literal["input"]
    params: InputParams


class KeyStep(_StepBase):
    type: Literal["key"]
    params: KeyParams


class WaitStep(_StepBase):
    type: Literal["wait"]
    params: WaitParams


class AppStep(_StepBase):
    type: Literal["app"]
    params: AppParams


class ShellStep(_StepBase):
    type: Literal["shell"]
    params: ShellParams


class AssertStep(_StepBase):
    type: Literal["assert"]
    params: AssertParams


class SubScriptStep(_StepBase):
    type: Literal["sub_script"]
    params: SubScriptParams


class ScreenshotStep(_StepBase):
    type: Literal["screenshot"]
    params: ScreenshotParams


Step = Annotated[
    ClickStep | LongClickStep | SwipeStep | DragStep | InputStep | KeyStep | WaitStep | AppStep | ShellStep | AssertStep | SubScriptStep | ScreenshotStep,
    Field(discriminator="type"),
]

STEP_MODELS: dict[str, type[_StepBase]] = {
    "click": ClickStep,
    "long_click": LongClickStep,
    "swipe": SwipeStep,
    "drag": DragStep,
    "input": InputStep,
    "key": KeyStep,
    "wait": WaitStep,
    "app": AppStep,
    "shell": ShellStep,
    "assert": AssertStep,
    "sub_script": SubScriptStep,
    "screenshot": ScreenshotStep,
}


TriState = Literal["follow", "on", "off"]


def _tri_state_value(value: Any) -> str:
    if value is None:
        return "follow"
    if isinstance(value, bool):
        return "on" if value else "off"
    return str(value)


class ScriptSettings(LooseModel):
    default_timeout_ms: int = Field(default=8000, ge=100, le=600_000)
    # 全节点默认停顿：节点自身 delay_*_ms=0（未单独设置）时使用，>0 即节点自定义。
    # 默认 0 = 不额外停顿；录制转换生成的脚本同样写 0，保留录制还原的真实间隔。
    default_delay_before_ms: int = Field(default=0, ge=0, le=600_000)
    default_delay_after_ms: int = Field(default=0, ge=0, le=600_000)
    # 回放节奏口径：
    # - gaps（默认，手写/旧脚本）：执行前 sleep(delay_before_ms)，节点自身耗时不在间隔内，
    #   会逐步累积滞后；
    # - anchored（录制转换生成）：delay_before_ms 表示「上一步动作起点 → 本步动作起点」的
    #   最小间隔，引擎用上一动作起点做锚，执行/记账耗时被后续等待吸收，不累积。
    timeline_mode: Literal["gaps", "anchored"] = "gaps"
    on_fail: Literal["abort", "continue"] = "abort"
    # 采集/截图开关三态：follow=跟随设置（全局默认），on=开，off=关；旧布尔兼容为 on/off。
    logcat: TriState = "follow"
    # logcat 范围：device=整机；app=只保留脚本涉及应用（按运行时 PID 过滤）。
    logcat_scope: Literal["device", "app"] = "device"
    # 可选显式包名；留空时从 app 节点 params.package 推断。
    logcat_package: str = Field(default="", max_length=200)
    # 域名抓包：follow 用全局 capture.network.enabled；network.mode!=domain 仍强制不可用。
    network_capture: TriState = "follow"
    # 设备状态只读采样：follow 用全局 capture.device_state.enabled（默认 true）。
    device_state: TriState = "follow"
    retry: Retry | None = None
    # 失败截图：follow 用全局 engine.screenshot_on_fail（默认 true）；节点级 screenshot_on_fail 仍需开。
    screenshot_on_fail: TriState = "follow"
    # 运行监听：每步截图；follow 用全局 engine.screenshot_each_step（默认 false）。
    screenshot_each_step: TriState = "follow"
    # 新建节点默认重跑安全性：只作为新节点初值，不参与运行时继承。
    default_rerun_safety: Literal["safe", "destructive", "stateful"] = "safe"
    # 运行边界（v0.4.3）：缺省/ null 等价于 mode="off"；旧脚本解析结果不变。
    boundary: BoundarySettings = Field(default_factory=BoundarySettings)

    @field_validator("boundary", mode="before")
    @classmethod
    def _default_boundary(cls, value: Any) -> Any:
        return {} if value is None else value

    @field_validator(
        "logcat",
        "network_capture",
        "device_state",
        "screenshot_on_fail",
        "screenshot_each_step",
        mode="before",
    )
    @classmethod
    def _coerce_tri_state(cls, value: Any) -> str:
        return _tri_state_value(value)


class ScriptDefaults(LooseModel):
    retry: Retry | None = None


class ScriptData(LooseModel):
    schema_version: int = 1
    name: str = Field(min_length=1, max_length=200)
    notes: str = ""
    variables: dict[str, str] = Field(default_factory=dict)
    # 必填参数：名字必须在 variables 里；运行创建时解析后为空 → VALIDATION_ERROR。
    required_variables: list[str] = Field(default_factory=list)
    settings: ScriptSettings = Field(default_factory=ScriptSettings)
    defaults: ScriptDefaults = Field(default_factory=ScriptDefaults)
    steps: list[Step] = Field(min_length=1, max_length=2000)

    @model_validator(mode="after")
    def _fold_legacy_retry_defaults(self) -> ScriptData:
        """把旧版脚本的 defaults.retry 折叠到 settings.retry，保持单一来源。

        旧版曾同时支持 defaults.retry 与 settings.retry，且引擎优先读 defaults.retry；
        编辑器只编辑 settings.retry，导致“脚本里看着没开、节点却继承了重试”。这里在
        解析时统一：settings.retry 已有值则保留，否则继承 defaults.retry，然后清空
        defaults.retry。存储层由前端 normalizeDraft 同步迁移，运行时这里兜底旧文件。
        """
        if self.defaults.retry is not None:
            if self.settings.retry is None:
                self.settings.retry = self.defaults.retry
            self.defaults.retry = None
        return self

    def step_ids(self) -> set[str]:
        return {step.id for step in self.steps}


# ---------------------------------------------------------------- 语义校验

# pydantic 会把 model_validator 里抛的 ValueError 包装成 "Value error, ..."，
# 这段前缀对用户没意义，展示前剥掉。
_PYDANTIC_MSG_PREFIXES = ("Value error, ", "Assertion failed, ")


def _strip_pydantic_prefix(message: str) -> str:
    for prefix in _PYDANTIC_MSG_PREFIXES:
        if message.startswith(prefix):
            return message[len(prefix) :]
    return message


def _error_subject(data: Any, loc: tuple[Any, ...]) -> str:
    """把「第几个节点」翻译成节点 id/名称，让报错能直接定位到节点（无则返回空串）。"""
    if not loc or loc[0] != "steps" or len(loc) < 2:
        return ""
    steps = data.get("steps") if isinstance(data, dict) else None
    if not isinstance(steps, list):
        return ""
    try:
        index = int(loc[1])
        step = steps[index]
    except (IndexError, TypeError, ValueError):
        return ""
    if not isinstance(step, dict):
        return ""
    step_id = str(step.get("id") or "").strip()
    name = str(step.get("name") or "").strip()
    if step_id and name:
        return f"节点 {step_id}（{name}）: "
    if step_id:
        return f"节点 {step_id}: "
    return f"第 {index + 1} 个节点: "


def validate_script(
    data: Any,
    known_script_ids: set[str] | None = None,
    disabled_script_ids: set[str] | None = None,
) -> dict[str, Any]:
    """返回 {valid, errors[], warnings[], script?}。errors 项：{path, code, message}。

    message 会带上节点 id/名称（如「节点 s3（点击1）: target by=text requires value」），
    因为前端 toast 只展示 message、不展示 path，只给 "target by=text requires value"
    用户根本不知道是哪个节点。

    known_script_ids / disabled_script_ids 用于 sub_script 引用的语义检查：不存在 → warning
    ``sub_script_missing``；已禁用 → warning ``sub_script_disabled``（运行预检会硬拦截）。
    """
    errors: list[dict[str, Any]] = []
    warnings: list[dict[str, Any]] = []
    try:
        script = ScriptData.model_validate(data)
    except ValidationError as exc:
        for err in exc.errors():
            loc = tuple(err.get("loc", ()))
            path = ".".join(str(part) for part in loc)
            message = _strip_pydantic_prefix(str(err.get("msg", "")))
            errors.append(
                {
                    "path": f"script.{path}" if path else "script",
                    "code": err.get("type", ""),
                    "message": f"{_error_subject(data, loc)}{message}",
                }
            )
        return {"valid": False, "errors": errors, "warnings": warnings}

    # 变量名必须能被 {{name}} 插值正则匹配，变量值内部也不能自引用/循环。
    for name in script.variables:
        if not valid_variable_name(str(name)):
            errors.append(
                {
                    "path": f"variables.{name}",
                    "code": "invalid_variable_name",
                    "message": f"变量名不合法：{name}（只允许字母/数字/下划线/点/短横线）",
                }
            )
    variable_cycle = find_variable_cycle(
        {str(key): str(value) for key, value in script.variables.items()}
    )
    if variable_cycle:
        errors.append(
            {
                "path": "variables",
                "code": "variable_cycle",
                "message": f"变量循环引用：{' → '.join(variable_cycle)}；变量值不能引用自己",
            }
        )

    required_seen: set[str] = set()
    for name in script.required_variables:
        key = str(name)
        if key in required_seen:
            errors.append(
                {
                    "path": "required_variables",
                    "code": "duplicate_required_variable",
                    "message": f"必填参数重复：{key}",
                }
            )
            continue
        required_seen.add(key)
        if key not in script.variables:
            errors.append(
                {
                    "path": "required_variables",
                    "code": "required_variable_undeclared",
                    "message": f"必填参数必须在脚本变量中声明：{key}",
                }
            )

    seen: set[str] = set()
    duplicated: set[str] = set()
    for step in script.steps:
        if step.id in seen:
            duplicated.add(step.id)
        seen.add(step.id)
    for dup in sorted(duplicated):
        errors.append({"path": f"steps[{dup}].id", "code": "duplicate_step_id", "message": f"节点 id 重复: {dup}"})

    for index, step in enumerate(script.steps):
        if step.on_fail and step.on_fail.action == "goto":
            target = step.on_fail.target_id or ""
            if target not in seen:
                errors.append(
                    {
                        "path": f"steps[{index}].on_fail.target_id",
                        "code": "goto_target_missing",
                        "message": f"goto 目标节点不存在: {target}",
                    }
                )
            elif target in duplicated:
                errors.append(
                    {
                        "path": f"steps[{index}].on_fail.target_id",
                        "code": "goto_target_ambiguous",
                        "message": f"goto 目标节点 id 重复，无法唯一定位: {target}",
                    }
                )

    for index, step in enumerate(script.steps):
        if step.type != "sub_script":
            continue
        sid = step.params.script_id
        if known_script_ids is not None and sid not in known_script_ids:
            warnings.append(
                {
                    "path": f"steps[{index}].params.script_id",
                    "code": "sub_script_missing",
                    "message": f"子脚本不存在（运行时会失败）: {sid}",
                }
            )
        elif disabled_script_ids is not None and sid in disabled_script_ids:
            warnings.append(
                {
                    "path": f"steps[{index}].params.script_id",
                    "code": "sub_script_disabled",
                    "message": f"子脚本已禁用（运行前需先启用或改指向）: {sid}",
                }
            )
    boundary_errors, boundary_warnings = _validate_boundary_settings(script.settings.boundary)
    errors.extend(boundary_errors)
    warnings.extend(boundary_warnings)
    return {"valid": not errors, "errors": errors, "warnings": warnings, "script": script}


def _validate_boundary_settings(boundary: BoundarySettings) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """运行边界语义校验：包名/规则列表空白与重复、应用内规则文本、strict 忽略规则 warning。"""
    errors: list[dict[str, Any]] = []
    warnings: list[dict[str, Any]] = []
    mode = str(boundary.mode)

    def add_error(path: str, code: str, message: str) -> None:
        errors.append({"path": path, "code": code, "message": message})

    allowed: set[str] = set()
    for index, raw in enumerate(boundary.allowed_packages):
        package = str(raw)
        if not package.strip() or package != package.strip():
            add_error(
                f"settings.boundary.allowed_packages[{index}]",
                "boundary_invalid_package",
                f"允许包名不能为空或含首尾空白：{raw!r}",
            )
            continue
        if package in allowed:
            add_error(
                f"settings.boundary.allowed_packages[{index}]",
                "boundary_duplicate_package",
                f"允许包名重复：{package}",
            )
            continue
        allowed.add(package)

    if mode != "off" and not boundary.allowed_packages:
        add_error(
            "settings.boundary.allowed_packages",
            "boundary_allowed_packages_required",
            "mode 不是 off 时 allowed_packages 不能为空",
        )

    seen_ids: set[str] = set()
    for index, rule in enumerate(boundary.rules):
        prefix = f"settings.boundary.rules[{index}]"
        if rule.id in seen_ids:
            add_error(f"{prefix}.id", "boundary_duplicate_rule_id", f"边界规则 id 重复：{rule.id}")
        seen_ids.add(rule.id)

        packages: set[str] = set()
        for pkg_index, raw in enumerate(rule.when_package):
            package = str(raw)
            if not package.strip() or package != package.strip():
                add_error(
                    f"{prefix}.when_package[{pkg_index}]",
                    "boundary_invalid_package",
                    f"规则 {rule.id} 的 when_package 不能为空或含首尾空白：{raw!r}",
                )
                continue
            if package in packages:
                add_error(
                    f"{prefix}.when_package[{pkg_index}]",
                    "boundary_duplicate_package",
                    f"规则 {rule.id} 的 when_package 重复：{package}",
                )
                continue
            packages.add(package)

        texts: set[str] = set()
        for text_index, raw in enumerate(rule.when_text_any):
            text = str(raw)
            if not text.strip():
                add_error(
                    f"{prefix}.when_text_any[{text_index}]",
                    "boundary_invalid_text",
                    f"规则 {rule.id} 的 when_text_any 不能为空字符串",
                )
                continue
            if text in texts:
                add_error(
                    f"{prefix}.when_text_any[{text_index}]",
                    "boundary_duplicate_text",
                    f"规则 {rule.id} 的 when_text_any 重复：{text}",
                )
                continue
            texts.add(text)

        if packages & allowed and not rule.when_text_any:
            add_error(
                f"{prefix}.when_text_any",
                "boundary_in_app_text_required",
                f"应用内规则 {rule.id}（when_package 含允许包）必须配置 when_text_any，避免在正常页面上误关闭",
            )

    if mode == "strict" and boundary.rules:
        warnings.append(
            {
                "path": "settings.boundary.rules",
                "code": "boundary_rules_ignored",
                "message": "strict 模式只检查前台包名，配置的 rules 不会生效",
            }
        )
    return errors, warnings


def parse_script(data: Any) -> ScriptData:
    return ScriptData.model_validate(data)


def empty_script(name: str = "未命名脚本") -> dict[str, Any]:
    return {
        "schema_version": 1,
        "name": name,
        "notes": "",
        "variables": {},
        "required_variables": [],
        "settings": {
            "default_timeout_ms": 8000,
            "default_delay_before_ms": 0,
            "default_delay_after_ms": 0,
            "on_fail": "abort",
            "logcat": "follow",
            "logcat_scope": "device",
            "logcat_package": "",
            "network_capture": "follow",
            "device_state": "follow",
            "retry": None,
            "screenshot_on_fail": "follow",
            "screenshot_each_step": "follow",
            "default_rerun_safety": "safe",
        },
        "defaults": {"retry": None},
        "steps": [
            {
                "id": "s1",
                "name": "点击元素",
                "type": "click",
                "description": "",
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
                "params": {"target": {"by": "text", "value": "登录", "index": 0}},
            }
        ],
    }
