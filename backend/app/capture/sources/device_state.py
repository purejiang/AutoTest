"""设备状态只读采样（v0.5.0，契约 §7.1 / §7.3）。

- 只执行只读命令：一次 ``adb -s <serial> shell <script>`` 批量取型号/版本/存储/
  飞行模式/移动数据/代理/网络类型/电量，以及前台应用的 PSS/RSS，
  按 ``echo @@MARKER`` 分段并在宿主侧解析；帧率由 v0.5.1 独立 ``metrics`` 源按 5s 采集；
- 存储作为设备基础信息只在开始/手动采样（开始/手动执行 ``df``），周期 ``interval``、结束与失败不执行 ``df``，
  降低持续采样的开销。电量与应用性能随每次采样更新。
- 解析器对 Android 10–16、HarmonyOS/EMUI 等 ROM 的字段缺失/差异全部降级
  （缺失为 ``None``/``false``，网络类型解析不了记 ``unknown``）；
- 运行期由 ``RunCollector`` 通过 ``DeviceStateSource`` 启动 ``DeviceStateCapture``：
  ``start`` 同步采基线（失败则抛出由 collector 记入 errors 且不创建空 artifact），
  ``interval_s > 0`` 时后台 daemon 线程按间隔单飞采样（上一轮未返回跳过本轮），
  ``step_fail`` 在节点失败时同步采样（3s 超时），``end`` 在 stop 时（恢复代理后）采样；
- 写 JSONL artifact：``artifacts/device_state/device_state_<safe_serial>_<ts>.jsonl``。
- 手动入口 ``sample_once(serial, timeout_s=4.0)`` 只采一次、不写 artifact，并更新
  ``latest(serial)``；不要求总开关之外的条件（总开关关闭时返回 None）。

注意：``serial`` 以 ``fake`` 开头代表内存 ``FakeDriver``（无真实硬件/adb）。运行级
``DeviceStateSource.start`` / 失败快照会对 fake-* 静默跳过，避免引擎/测试触达宿主 adb；
手动 ``sample_once`` 与新单测可通过 monkeypatch ``_run_adb`` 或使用非 fake serial。
"""

from __future__ import annotations

import copy
import json
import re
import threading
import time
from pathlib import Path
from typing import Any

from ... import config
from ...artifacts import artifact_row, safe_artifact_name, safe_serial
from ...db import session_scope
from ...logs import logger
from ...models import now_iso
from ..mode import get_setting, resolve_mode

_LOCK = threading.RLock()
_ACTIVE: dict[int, DeviceStateCapture] = {}
# serial -> 最近一次样本（运行采样/手动样本均更新）
_LATEST: dict[str, dict[str, Any]] = {}

DEFAULT_INTERVAL_S = 10
MAX_INTERVAL_S = 600
SAMPLE_TIMEOUT_S = 4.0
SNAPSHOT_TIMEOUT_S = 3.0
STOP_JOIN_TIMEOUT_S = 2.0

# 存储作为设备基础信息只在开始/手动采样；周期、结束、失败均不跑 df。
_STORAGE_TRIGGERS = frozenset({"start", "manual"})


def _batch_script(*, include_storage: bool) -> str:
    lines = [
        "echo @@MODEL; getprop ro.product.model",
        "echo @@RELEASE; getprop ro.build.version.release",
        "echo @@SDK; getprop ro.build.version.sdk",
    ]
    if include_storage:
        lines.append("echo @@DF; df -k /data")
    lines += [
        "echo @@AIRPLANE; settings get global airplane_mode_on",
        "echo @@MOBILE; settings get global mobile_data",
        "echo @@PROXY; settings get global http_proxy",
        "echo @@CONN; dumpsys connectivity",
        "echo @@BATTERY; dumpsys battery",
        # 当前焦点窗口 → 应用包名；随后只读采该应用的 PSS/RSS。
        "FOCUS=$(dumpsys window | grep -E 'mCurrentFocus=Window|mFocusedApp=ActivityRecord' "
        "| grep -v '=null' | tail -n 1)",
        "PKG=$(echo \"$FOCUS\" | sed -E 's/.* ([A-Za-z0-9_.]+)\\/[^ ]*.*/\\1/')",
        "echo @@FOCUS; echo \"$FOCUS\"",
        "echo @@PKG; echo \"$PKG\"",
        "echo @@MEM; [ -n \"$PKG\" ] && dumpsys meminfo \"$PKG\"",
    ]
    return "\n".join(lines)


_BATCH_SCRIPT = _batch_script(include_storage=True)
_INTERVAL_BATCH_SCRIPT = _batch_script(include_storage=False)
_SECTION_KEYS = (
    "model",
    "release",
    "sdk",
    "df",
    "airplane",
    "mobile",
    "proxy",
    "conn",
    "battery",
    "focus",
    "pkg",
    "mem",
    "gfx",
)
_MARKER_RE = re.compile(
    r"(?m)^@@(MODEL|RELEASE|SDK|DF|AIRPLANE|MOBILE|PROXY|CONN|BATTERY|FOCUS|PKG|MEM|GFX)\s*$"
)


class DeviceStateError(RuntimeError):
    """设备状态采样/基线启动失败。"""


def _is_fake(serial: str | None) -> bool:
    return str(serial or "").startswith("fake")


# ================================================================ 配置 / 开关
def enabled() -> bool:
    """设备状态采集总开关（默认 true）。"""
    return bool(config.get("capture.device_state.enabled", True))


def script_enabled(script_settings: Any) -> bool:
    """脚本 device_state 有效开关（三态）：follow 用全局默认，on/off 覆盖。"""
    return resolve_mode(get_setting(script_settings, "device_state", "follow"), enabled())


def wants_run_capture(script_settings: Any = None) -> bool:
    """运行期是否采设备状态：按三态与全局默认解析。"""
    return script_enabled(script_settings)


def configured_interval_s() -> int:
    raw = config.get("capture.device_state.interval_s", DEFAULT_INTERVAL_S)
    try:
        value = int(raw)
    except (TypeError, ValueError):
        value = DEFAULT_INTERVAL_S
    return max(0, min(MAX_INTERVAL_S, value))


# ================================================================ 解析器
def _last_line(text: Any) -> str:
    lines = [line.strip() for line in str(text or "").replace("\r", "").splitlines()]
    lines = [line for line in lines if line]
    return lines[-1] if lines else ""


def parse_getprop(text: Any) -> str | None:
    """解析 getprop 输出：空/null/undefined → None；多行取最后一条非空值。"""
    value = _last_line(text)
    if not value or value.lower() in ("null", "undefined"):
        return None
    return value


def parse_settings_bool(text: Any) -> bool:
    """解析 ``settings get global`` 布尔值：1/true/yes/on 为 True，其余（含 null/空）False。"""
    value = _last_line(text).lower()
    return value in ("1", "true", "yes", "on")


def parse_proxy(text: Any) -> str | None:
    """解析 ``http_proxy``：null/空/:0 归一为 None。"""
    value = _last_line(text)
    if not value:
        return None
    if value.lower() in ("null", "none", "undefined", ":0", "0"):
        return None
    return value


def parse_df(text: Any) -> dict[str, int] | None:
    """解析 ``df -k /data``。

    兼容单行/多行（文件系统名与数值分行的折行）、头部、``/data`` 非最后一行；
    缺省取最后一行数据行。``use_pct`` 由宿主按 ``used/(used+avail)`` 四舍五入计算。
    无法解析返回 None。
    """
    rows: list[tuple[str, int, int, int]] = []
    pending: list[str] = []
    raw_text = str(text or "").replace("\r", "")
    for raw in raw_text.splitlines():
        line = raw.strip()
        if not line:
            continue
        tokens = line.split()
        low = line.lower()
        if tokens and (tokens[0].lower() in ("filesystem", "文件系统") or "1k-blocks" in low):
            pending = []
            continue
        if pending:
            tokens = pending + tokens
            pending = []
        mount_idx = -1
        for idx in range(len(tokens) - 1, -1, -1):
            if tokens[idx].startswith("/"):
                mount_idx = idx
                break
        if mount_idx >= 1:
            nums: list[int] = []
            for token in tokens[:mount_idx]:
                if token.isdigit():
                    nums.append(int(token))
            if len(nums) >= 3:
                rows.append((tokens[mount_idx], nums[0], nums[1], nums[2]))
                pending = []
                continue
            # 有挂载点但列数/数值不足：视为异常行，不把它的片段带入下一行
            pending = []
            continue
        # 无挂载点：可能是折行后的文件系统名前缀/数值前缀，保留待下一行合并
        # 仅保留不含百分比且 token 数不多的片段，避免把普通无效输出拼接成假数据
        if len(tokens) <= 8 and not any("%" in token for token in tokens):
            pending = tokens[-4:]
        else:
            pending = []
    if not rows:
        return None
    chosen = None
    for row in rows:
        if row[0] == "/data":
            chosen = row
    if chosen is None:
        chosen = rows[-1]
    _mount, total_kb, used_kb, free_kb = chosen
    denom = used_kb + free_kb
    use_pct = int(used_kb * 100.0 / denom + 0.5) if denom > 0 else 0
    use_pct = max(0, min(100, use_pct))
    return {
        "total_kb": int(total_kb),
        "used_kb": int(used_kb),
        "free_kb": int(free_kb),
        "use_pct": int(use_pct),
    }


def _network_agent_blocks(text: str) -> list[str]:
    blocks: list[str] = []
    start = 0
    while True:
        idx = text.find("NetworkAgentInfo{", start)
        if idx < 0:
            break
        brace = text.find("{", idx)
        depth = 0
        end = len(text)
        i = brace
        while i < len(text):
            ch = text[i]
            if ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth <= 0:
                    end = i + 1
                    break
            i += 1
        blocks.append(text[idx:end])
        if end <= idx:
            break
        start = end
    return blocks


def _transport_kind(block: str) -> str | None:
    if "TRANSPORT_WIFI" in block:
        return "wifi"
    if "TRANSPORT_CELLULAR" in block:
        return "mobile"
    if "TRANSPORT_ETHERNET" in block:
        return "ethernet"
    if re.search(
        r"TRANSPORT_(?:VPN|BLUETOOTH|WIFI_AWARE|LOWPAN|USB|SATELLITE|WIFI_RTT|THREAD)",
        block,
    ):
        return "other"
    return None


def parse_connectivity(text: Any) -> str:
    """解析 ``dumpsys connectivity`` 的当前默认网络类型。

    返回 ``wifi | mobile | ethernet | other | none | unknown``；兼容 Android 10/13/16
    与 HarmonyOS 的 ``Active default network`` + 跨行 ``NetworkAgentInfo`` 块。
    """
    raw_text = str(text or "").replace("\r", "")
    if not raw_text.strip():
        return "unknown"
    match = re.search(
        r"Active\s+default\s+network\s*[:=]\s*([A-Za-z0-9_]+)",
        raw_text,
        re.IGNORECASE,
    )
    if match is None:
        match = re.search(
            r"mActiveDefaultNetwork\s*[:=]\s*([A-Za-z0-9_]+)",
            raw_text,
            re.IGNORECASE,
        )
    if match is None:
        return "unknown"
    token = match.group(1).strip().lower()
    if token in ("none", "null", "0"):
        return "none"
    if not token.isdigit():
        return "unknown"
    active_id = token
    blocks = _network_agent_blocks(raw_text)
    candidates = [
        block
        for block in blocks
        if re.search(rf"\bnetwork\{{\s*{re.escape(active_id)}(?:\D|$)", block)
    ]
    if not candidates:
        return "unknown"
    for block in candidates:
        kind = _transport_kind(block)
        if kind is not None:
            return kind
    return "other"


def parse_battery(text: Any) -> dict[str, Any]:
    """解析 ``dumpsys battery``：level（0–100 或缺省 None）、charging 与可选 temperature_c（℃）。"""
    raw_text = str(text or "").replace("\r", "")
    level: int | None = None
    level_match = re.search(r"(?im)^\s*level:\s*(-?\d+)", raw_text)
    if level_match is not None:
        value = int(level_match.group(1))
        if 0 <= value <= 100:
            level = value
    powered: list[bool] = []
    for name in ("AC", "USB", "Wireless"):
        item = re.search(rf"(?im)^\s*{name}\s+powered\s*:\s*(true|false)\b", raw_text)
        if item is not None:
            powered.append(item.group(1).lower() == "true")
    charging = any(powered)
    if not powered:
        status_match = re.search(r"(?im)^\s*status:\s*(\d+)", raw_text)
        if status_match is not None and int(status_match.group(1)) in (2, 5):
            charging = True
    battery: dict[str, Any] = {"level": level, "charging": bool(charging)}
    temp_match = re.search(r"(?im)^\s*temperature\s*:\s*(-?\d+)\s*$", raw_text)
    if temp_match is not None:
        celsius = int(temp_match.group(1)) / 10.0
        if -20.0 <= celsius <= 120.0:
            battery["temperature_c"] = round(celsius, 1)
    return battery


_PACKAGE_NAME_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$")
_FOCUS_PACKAGE_RE = re.compile(r"\b([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+)/")


def parse_package_name(text: Any) -> str | None:
    """解析 shell 提取出的前台包名；非法/空返回 None。"""
    value = _last_line(text)
    if not value or not _PACKAGE_NAME_RE.match(value):
        return None
    return value


def parse_foreground_package(text: Any) -> str | None:
    """从 ``dumpsys window`` 的 mCurrentFocus/mFocusedApp 行提取前台包名。"""
    raw = str(text or "").replace("\r", "")
    for line in reversed(raw.splitlines()):
        if "mCurrentFocus=" not in line and "mFocusedApp=" not in line:
            continue
        if "=null" in line or "Window{null" in line:
            continue
        match = _FOCUS_PACKAGE_RE.search(line)
        if match is not None:
            return match.group(1)
    return parse_package_name(raw)


def parse_meminfo(text: Any) -> dict[str, int | None]:
    """解析 ``dumpsys meminfo <package>`` 的 App Summary TOTAL PSS/RSS（KB）。"""
    raw = str(text or "").replace("\r", "")
    pss: int | None = None
    rss: int | None = None

    def _value(pattern: str) -> int | None:
        match = re.search(pattern, raw, re.IGNORECASE | re.MULTILINE)
        if match is None:
            return None
        try:
            number = int(match.group(1).replace(",", ""))
        except ValueError:
            return None
        return number if number >= 0 else None

    pss = _value(r"\bTOTAL\s+PSS\s*:\s*([\d,]+)")
    rss = _value(r"\bTOTAL\s+RSS\s*:\s*([\d,]+)")
    if pss is None:
        # 旧版/精简 meminfo 没有 App Summary 时，退回明细表的 TOTAL 行首列（Pss Total）。
        pss = _value(r"^\s*TOTAL\s+([\d,]+)\b")
    return {"pss_kb": pss, "rss_kb": rss}


def parse_gfxinfo(text: Any) -> dict[str, Any]:
    """解析 ``dumpsys gfxinfo <package> framestats`` 的帧数/卡顿率与近期 FPS。

    - ``frames``：进程累计渲染帧数，可用于相邻两次采样的差值 FPS；
    - ``fps_recent``：基于 FrameCompleted 时间戳与 gfxinfo Uptime 的最近约 2s FPS；
      若没有可用时间戳/上限，返回 None（由采样会话在下一轮用帧数差补齐）。
    """
    raw = str(text or "").replace("\r\n", "\n").replace("\r", "\n")
    frames: int | None = None
    janky_pct: float | None = None
    fps_recent: float | None = None
    frames_match = re.search(r"(?im)^\s*Total\s+frames\s+rendered\s*:\s*(\d+)", raw)
    if frames_match is not None:
        frames = int(frames_match.group(1))
    janky_match = re.search(
        r"(?im)^\s*Janky\s+frames\s*:\s*\d+\s*\(([\d.]+)%\)", raw
    )
    if janky_match is not None:
        try:
            janky_pct = round(float(janky_match.group(1)), 2)
        except ValueError:
            janky_pct = None

    uptime_ns: int | None = None
    uptime_match = re.search(r"(?im)^\s*Uptime\s*:\s*(\d+)", raw)
    if uptime_match is not None:
        try:
            uptime_ns = int(uptime_match.group(1)) * 1_000_000
        except ValueError:
            uptime_ns = None

    header: list[str] | None = None
    stamps: list[int] = []
    for line in raw.splitlines():
        stripped = line.strip()
        if stripped.startswith("Flags,"):
            header = [part.strip() for part in stripped.split(",")]
            continue
        if header is None or not stripped or not stripped[0].isdigit():
            continue
        parts = [part.strip() for part in stripped.split(",")]
        if len(parts) < len(header):
            continue
        row = dict(zip(header, parts, strict=False))
        column = next(
            (
                name
                for name in ("FrameCompleted", "IntendedVsync", "Vsync")
                if name in row and row.get(name)
            ),
            None,
        )
        if column is None:
            continue
        try:
            stamp = int(row[column].split()[0])
        except (ValueError, IndexError):
            continue
        if 0 < stamp < 9_000_000_000_000_000_000:
            stamps.append(stamp)

    if stamps:
        # timestamps 通常随 PROFILEDATA 行递增；排序后取最近窗口，避免乱序/回绕。
        stamps.sort()
        if uptime_ns is not None:
            window_start = uptime_ns - 2_000_000_000
            recent = [stamp for stamp in stamps if window_start <= stamp <= uptime_ns + 2_000_000_000]
            if len(recent) >= 2:
                span_s = (recent[-1] - recent[0]) / 1_000_000_000
                if span_s > 0:
                    fps_recent = round(min(1000.0, (len(recent) - 1) / span_s), 1)
            elif stamps[-1] < window_start:
                fps_recent = 0.0
        else:
            recent = stamps[-90:]
            if len(recent) >= 2:
                span_s = (recent[-1] - recent[0]) / 1_000_000_000
                if span_s > 0:
                    fps_recent = round(min(1000.0, (len(recent) - 1) / span_s), 1)
    elif frames == 0:
        fps_recent = 0.0
    return {"frames": frames, "janky_pct": janky_pct, "fps_recent": fps_recent}


def parse_batch_output(text: Any) -> dict[str, str]:
    """把批量 shell 输出按 ``@@MARKER`` 分段，返回小写 key → 段文本。"""
    normalized = str(text or "").replace("\r\n", "\n").replace("\r", "\n")
    matches = list(_MARKER_RE.finditer(normalized))
    sections: dict[str, str] = {key: "" for key in _SECTION_KEYS}
    for index, marker in enumerate(matches):
        key = marker.group(1).lower()
        start = marker.end()
        if start < len(normalized) and normalized[start] == "\n":
            start += 1
        end = matches[index + 1].start() if index + 1 < len(matches) else len(normalized)
        sections[key] = normalized[start:end].strip("\n")
    return sections


def _parse_sdk(text: Any) -> int | None:
    value = parse_getprop(text)
    if value is None:
        return None
    match = re.search(r"\d+", value)
    return int(match.group(0)) if match is not None else None


def build_record(
    raw: Any,
    trigger: str,
    *,
    step_id: str | None = None,
    node_address: str | None = None,
    step_result_id: int | None = None,
    ts: str | None = None,
    include_storage: bool | None = None,
) -> dict[str, Any]:
    """把批量输出/分段字典构造成一条 DeviceStateRecord。

    仅 ``start``/``manual`` 默认解析存储（基础信息）；周期/结束/失败默认不解析。帧率/卡顿率不在此处
    采样，由独立 ``metrics`` 源负责。
    """
    sections = raw if isinstance(raw, dict) else parse_batch_output(raw)
    trigger_name = str(trigger)
    storage_enabled = (
        trigger_name in _STORAGE_TRIGGERS if include_storage is None else bool(include_storage)
    )
    mem = parse_meminfo(sections.get("mem", ""))
    package = parse_foreground_package(sections.get("focus", "")) or parse_package_name(
        sections.get("pkg", "")
    )
    record: dict[str, Any] = {
        "ts": str(ts) if ts else now_iso(),
        "trigger": trigger_name,
        "storage": parse_df(sections.get("df", "")) if storage_enabled else None,
        "network": {
            "type": parse_connectivity(sections.get("conn", "")),
            "airplane": parse_settings_bool(sections.get("airplane", "")),
            "mobile_data": parse_settings_bool(sections.get("mobile", "")),
            "proxy": parse_proxy(sections.get("proxy", "")),
        },
        "battery": parse_battery(sections.get("battery", "")),
        "app": {
            "package": package,
            "pss_kb": mem.get("pss_kb"),
            "rss_kb": mem.get("rss_kb"),
        },
    }
    if trigger_name == "start":
        record["device"] = {
            "model": parse_getprop(sections.get("model", "")),
            "android": parse_getprop(sections.get("release", "")),
            "sdk": _parse_sdk(sections.get("sdk", "")),
        }
    if trigger_name == "step_fail":
        record["step_id"] = step_id
        record["node_address"] = node_address
        record["step_result_id"] = int(step_result_id) if step_result_id is not None else None
    return record


# ================================================================ adb 采样
def _run_adb(args: list[str], timeout_s: float = 15) -> Any:
    """adb 执行包装（测试可 monkeypatch）。"""
    from ...android import adb

    return adb.run_adb(list(args), timeout_s=timeout_s)


def _sample_record(
    serial: str,
    trigger: str,
    timeout_s: float,
    *,
    step_fields: dict[str, Any] | None = None,
    include_storage: bool | None = None,
) -> dict[str, Any] | None:
    """执行一次只读批处理采样；任何异常/超时/非 0 退出码返回 None 不抛出。"""
    storage_enabled = (
        str(trigger) in _STORAGE_TRIGGERS if include_storage is None else bool(include_storage)
    )
    script = _BATCH_SCRIPT if storage_enabled else _INTERVAL_BATCH_SCRIPT
    args = ["-s", str(serial), "shell", script]
    try:
        result = _run_adb(args, timeout_s=timeout_s)
    except Exception as exc:  # noqa: BLE001 - 采样失败只告警
        logger.warning("device state sample failed for %s (%s): %s", serial, trigger, exc)
        return None
    if isinstance(result, str):
        stdout = result
    else:
        try:
            code = int(getattr(result, "code", 1))
        except (TypeError, ValueError):
            code = 1
        if code != 0:
            stderr = str(getattr(result, "stderr", "") or "")[:200]
            logger.warning(
                "device state sample failed for %s (%s): adb code=%s %s",
                serial,
                trigger,
                code,
                stderr,
            )
            return None
        stdout = str(getattr(result, "stdout", "") or "")
    try:
        return build_record(
            stdout,
            trigger,
            include_storage=storage_enabled,
            **(step_fields or {}),
        )
    except Exception as exc:  # noqa: BLE001 - 解析失败只告警
        logger.warning("device state parse failed for %s (%s): %s", serial, trigger, exc)
        return None


def _remember_latest(serial: str, record: dict[str, Any]) -> None:
    with _LOCK:
        _LATEST[str(serial)] = copy.deepcopy(record)


def sample_once(serial: str, timeout_s: float = SAMPLE_TIMEOUT_S) -> dict[str, Any] | None:
    """手动单次只读采样：不写 artifact，成功更新 ``latest(serial)``；失败返回 None。"""
    if not enabled():
        return None
    key = str(serial)
    record = _sample_record(key, "manual", float(timeout_s))
    if record is None:
        return None
    _remember_latest(key, record)
    return copy.deepcopy(record)


def latest(serial: str) -> dict[str, Any] | None:
    """该设备最近一次样本（运行采样或手动样本），无则 None。"""
    with _LOCK:
        record = _LATEST.get(str(serial))
        return copy.deepcopy(record) if record is not None else None


# ================================================================ 采样会话
class DeviceStateCapture:
    """单个 run 的设备状态采集会话：基线 + 周期采样 + 关键点采样 + JSONL artifact。"""

    def __init__(
        self,
        serial: str,
        run_id: int,
        interval_s: int | None = None,
        started_by_run: bool = True,
    ) -> None:
        self.serial = str(serial)
        self.run_id = int(run_id)
        self.interval_s = (
            configured_interval_s() if interval_s is None else max(0, min(MAX_INTERVAL_S, int(interval_s)))
        )
        self.started_by_run = bool(started_by_run)
        self.started = False
        self.path: Path | None = None
        self._file: Any = None
        self._file_lock = threading.RLock()
        self._sample_lock = threading.Lock()
        self._stop_lock = threading.Lock()
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None
        self._stopped = False
        self._closed = False
        self._result: dict[str, Any] | None = None
        self._samples = 0
        self._device: dict[str, Any] | None = None
        self._last: dict[str, Any] | None = None
        self._started_at = now_iso()
        self._ended_at: str | None = None
        self._started_monotonic = time.monotonic()

    @property
    def active(self) -> bool:
        return self.started and not self._stopped

    @property
    def samples(self) -> int:
        return self._samples

    def size(self) -> int:
        try:
            return self.path.stat().st_size if self.path is not None else 0
        except OSError:
            return 0

    def state(self) -> dict[str, Any]:
        return {
            "serial": self.serial,
            "active": self.active,
            "enabled": enabled(),
            "samples": self._samples,
            "interval_s": self.interval_s,
            "path": str(self.path) if self.path is not None else None,
            "size": self.size(),
            "started_at": self._started_at,
            "ended_at": self._ended_at,
            "run_id": self.run_id,
            "started_by_run": self.started_by_run,
            "last": copy.deepcopy(self._last),
        }

    def _append(self, record: dict[str, Any]) -> bool:
        line = json.dumps(record, ensure_ascii=False) + "\n"
        with self._file_lock:
            if self._closed or self._file is None:
                return False
            try:
                self._file.write(line)
                self._file.flush()
            except OSError as exc:  # pragma: no cover - 磁盘异常
                logger.warning("device state record write failed for %s: %s", self.serial, exc)
                return False
            self._samples += 1
            self._last = copy.deepcopy(record)
            if record.get("trigger") == "start" and isinstance(record.get("device"), dict):
                self._device = copy.deepcopy(record["device"])
        _remember_latest(self.serial, record)
        return True

    def start(self) -> DeviceStateCapture:
        baseline = _sample_record(
            self.serial, "start", SAMPLE_TIMEOUT_S, include_storage=True
        )
        if baseline is None:
            raise DeviceStateError(f"device state baseline sample failed: {self.serial}")
        path: Path | None = None
        try:
            directory = config.artifacts_dir() / "device_state"
            directory.mkdir(parents=True, exist_ok=True)
            timestamp = time.strftime("%Y%m%d_%H%M%S", time.localtime())
            path = directory / f"device_state_{safe_serial(self.serial)}_{timestamp}.jsonl"
            handle = path.open("a", encoding="utf-8")
        except OSError as exc:
            raise DeviceStateError(f"device state file create failed: {exc}") from exc
        with self._file_lock:
            self.path = path
            self._file = handle
        self._started_at = str(baseline.get("ts") or self._started_at)
        if not self._append(baseline):
            self._cleanup_failed_start()
            raise DeviceStateError(f"device state baseline write failed: {self.serial}")
        self.started = True
        with _LOCK:
            _ACTIVE[self.run_id] = self
        if self.interval_s > 0:
            self._thread = threading.Thread(
                target=self._loop,
                name=f"device-state-{safe_serial(self.serial)}",
                daemon=True,
            )
            self._thread.start()
        logger.info(
            "device state capture started: run=%s serial=%s interval_s=%s path=%s",
            self.run_id,
            self.serial,
            self.interval_s,
            self.path,
        )
        return self

    def _cleanup_failed_start(self) -> None:
        with self._file_lock:
            handle = self._file
            self._file = None
            self._closed = True
            if handle is not None:
                try:
                    handle.close()
                except OSError:  # pragma: no cover
                    pass
        if self.path is not None:
            try:
                if self.path.exists() and self.path.stat().st_size == 0:
                    self.path.unlink()
            except OSError:  # pragma: no cover
                pass

    def _loop(self) -> None:
        while not self._stop_event.wait(self.interval_s):
            if self._stopped:
                break
            if not self._sample_lock.acquire(blocking=False):
                continue
            try:
                record = _sample_record(
                    self.serial, "interval", SAMPLE_TIMEOUT_S, include_storage=False
                )
            finally:
                self._sample_lock.release()
            if record is not None:
                self._append(record)

    def _sample_end(self) -> None:
        if not self._sample_lock.acquire(blocking=False):
            return
        try:
            record = _sample_record(
                self.serial, "end", SAMPLE_TIMEOUT_S, include_storage=False
            )
        finally:
            self._sample_lock.release()
        if record is not None:
            self._append(record)

    def record_step_fail(self, step_ctx: Any) -> bool:
        """运行期拥有本采集时，把 step_fail 样本同步追加到运行 JSONL（单飞、3s 超时）。"""
        if self._stopped or self._stop_event.is_set():
            return False
        if not self._sample_lock.acquire(blocking=False):
            return False
        try:
            step = getattr(step_ctx, "step", None)
            step_fields = {
                "step_id": getattr(step, "id", None),
                "node_address": getattr(step_ctx, "address", None),
                "step_result_id": getattr(step_ctx, "step_result_id", None),
            }
            record = _sample_record(
                self.serial,
                "step_fail",
                SNAPSHOT_TIMEOUT_S,
                step_fields=step_fields,
                include_storage=False,
            )
        finally:
            self._sample_lock.release()
        if record is None:
            return False
        return self._append(record)

    def stop(self) -> dict[str, Any] | None:
        """停止采样线程（最多等待 2s）、追加 end 样本、关闭文件并写 artifact 行；幂等。"""
        with self._stop_lock:
            if self._stopped:
                return copy.deepcopy(self._result)
            self._stopped = True
        self._stop_event.set()
        thread = self._thread
        if thread is not None and thread.is_alive():
            thread.join(timeout=STOP_JOIN_TIMEOUT_S)
        try:
            self._sample_end()
        except Exception:  # pragma: no cover - end 采样失败不影响收尾
            logger.warning("device state end sample failed for %s", self.serial, exc_info=True)
        self._ended_at = now_iso()
        with self._file_lock:
            handle = self._file
            self._file = None
            self._closed = True
            if handle is not None:
                try:
                    handle.flush()
                except OSError:
                    pass
                try:
                    handle.close()
                except OSError:  # pragma: no cover
                    pass
        with _LOCK:
            if _ACTIVE.get(self.run_id) is self:
                _ACTIVE.pop(self.run_id, None)
        path = self.path
        size = self.size()
        duration_ms = int((time.monotonic() - self._started_monotonic) * 1000)
        artifact_id: int | None = None
        if path is not None:
            try:
                with session_scope() as db:
                    row = artifact_row(
                        run_id=self.run_id,
                        step_result_id=None,
                        kind="device_state",
                        name=f"device state {self.serial}",
                        path=path,
                        size=size,
                        meta={
                            "serial": self.serial,
                            "samples": self._samples,
                            "interval_s": self.interval_s,
                            "started_at": self._started_at,
                            "duration_ms": duration_ms,
                            "started_by_run": self.started_by_run,
                            "device": copy.deepcopy(self._device),
                            "last": copy.deepcopy(self._last),
                        },
                    )
                    db.add(row)
                    db.flush()
                    artifact_id = getattr(row, "id", None)
            except Exception as exc:  # pragma: no cover - 落库失败不丢文件
                logger.warning("device state artifact row insert failed: %s", exc)
        result = {
            "serial": self.serial,
            "started": self.started,
            "active": False,
            "samples": self._samples,
            "interval_s": self.interval_s,
            "started_at": self._started_at,
            "ended_at": self._ended_at,
            "duration_ms": duration_ms,
            "path": str(path) if path is not None else None,
            "size": size,
            "artifact_id": artifact_id,
            "device": copy.deepcopy(self._device),
            "last": copy.deepcopy(self._last),
        }
        self._result = result
        logger.info(
            "device state capture stopped: run=%s serial=%s samples=%s path=%s",
            self.run_id,
            self.serial,
            self._samples,
            path,
        )
        return copy.deepcopy(result)


# DeviceStateSampler 为直觉别名（采集会话）。
DeviceStateSampler = DeviceStateCapture


def active_capture(serial: str) -> DeviceStateCapture | None:
    with _LOCK:
        for capture in _ACTIVE.values():
            if capture.serial == str(serial) and capture.active:
                return capture
    return None


def active_for_run(run_id: int) -> DeviceStateCapture | None:
    try:
        key = int(run_id)
    except (TypeError, ValueError):
        return None
    with _LOCK:
        capture = _ACTIVE.get(key)
    return capture if capture is not None and capture.active else None


def owns_capture(run_id: int, serial: str | None = None) -> bool:
    capture = active_for_run(run_id)
    if capture is None:
        return False
    if serial is not None and capture.serial != str(serial):
        return False
    return True


def status(serial: str) -> dict[str, Any]:
    """设备状态源状态（供 API/collector 参考）：活跃会话或最近样本。"""
    key = str(serial)
    capture = active_capture(key)
    if capture is not None:
        state = capture.state()
        state["last"] = state.get("last") or latest(key)
        return state
    return {
        "serial": key,
        "active": False,
        "enabled": enabled(),
        "samples": 0,
        "interval_s": configured_interval_s(),
        "path": None,
        "size": 0,
        "started_at": None,
        "ended_at": None,
        "run_id": None,
        "started_by_run": False,
        "last": latest(key),
    }


def shutdown_all() -> None:
    with _LOCK:
        captures = list(_ACTIVE.values())
    for capture in captures:
        try:
            capture.stop()
        except Exception as exc:  # pragma: no cover
            logger.warning("device state shutdown failed for %s: %s", capture.serial, exc)


# ================================================================ 失败快照 / 采集源适配
def snapshot_step_failure(ctx: Any, step_ctx: Any) -> list[Any]:
    """节点失败现场的设备状态快照。

    本 run 拥有活跃运行级采集 → 同步追加 ``trigger=step_fail`` 记录到运行 JSONL，返回 []；
    否则单次采样写节点切片 JSONL artifact 行（不落库，由调用方 session.add_all）。
    """
    serial = str(getattr(ctx, "serial", "") or "")
    if not serial or not wants_run_capture(getattr(ctx, "script_settings", None)):
        return []
    try:
        run_id = int(ctx.run_id)
    except (TypeError, ValueError):
        return []
    step = getattr(step_ctx, "step", None)
    step_result_id = getattr(step_ctx, "step_result_id", None)
    address = str(getattr(step_ctx, "address", "") or "")
    capture = active_for_run(run_id)
    if capture is not None and capture.serial == serial:
        try:
            capture.record_step_fail(step_ctx)
        except Exception:  # noqa: BLE001 - 快照失败只告警，不能影响运行
            logger.warning("device state step_fail record failed for run=%s", run_id, exc_info=True)
        return []
    if _is_fake(serial):
        return []
    record = _sample_record(
        serial,
        "step_fail",
        SNAPSHOT_TIMEOUT_S,
        step_fields={
            "step_id": getattr(step, "id", None),
            "node_address": address or None,
            "step_result_id": step_result_id,
        },
    )
    if record is None:
        return []
    _remember_latest(serial, record)
    run_dir = config.artifacts_dir() / f"run_{run_id}"
    run_dir.mkdir(parents=True, exist_ok=True)
    stamp = int(time.time() * 1000)
    safe_step = safe_artifact_name(f"{address}_{getattr(step, 'id', '')}", "step")
    path = run_dir / f"{stamp}_step{step_result_id}_{safe_step}_fail_state.jsonl"
    try:
        path.write_text(json.dumps(record, ensure_ascii=False) + "\n", encoding="utf-8")
    except OSError as exc:
        logger.warning("device state failure snapshot write failed: %s", exc)
        return []
    return [
        artifact_row(
            run_id=run_id,
            step_result_id=step_result_id or None,
            kind="device_state",
            name=safe_artifact_name(
                f"{address}_{getattr(step, 'id', '')}-fail-state", "fail-state"
            ),
            path=path,
            size=path.stat().st_size,
            meta={
                "reason": "step_failure",
                "step_id": getattr(step, "id", None),
                "node_address": address,
                "samples": 1,
                "derived": False,
                "capture_owner": "none",
                "trigger": "step_fail",
            },
        )
    ]


class DeviceStateSource:
    """设备状态的 CaptureSource 适配：运行期采集由 RunCollector 编排。"""

    name = "device_state"

    def wants(self, script_settings: Any) -> bool:
        return wants_run_capture(script_settings)

    def start(self, ctx: Any) -> DeviceStateCapture | None:
        if not self.wants(getattr(ctx, "script_settings", None)):
            return None
        serial = str(getattr(ctx, "serial", "") or "")
        if not serial:
            raise DeviceStateError("device state capture requires a serial")
        if _is_fake(serial):
            # fake-* 为内存 FakeDriver，无真实硬件/adb：静默不启动（不报错、不产生 artifact）。
            return None
        capture = DeviceStateCapture(
            serial,
            int(ctx.run_id),
            interval_s=configured_interval_s(),
            started_by_run=True,
        )
        return capture.start()

    def stop(self, handle: Any) -> dict[str, Any] | None:
        if handle is None:
            return None
        try:
            return handle.stop()
        except Exception as exc:  # noqa: BLE001 - 隔离为摘要错误，由 collector 记录
            logger.warning("device state stop failed: %s", exc)
            return {
                "started": bool(getattr(handle, "started", False)),
                "samples": int(getattr(handle, "_samples", 0) or 0),
                "error": str(exc),
            }

    def snapshot(self, ctx: Any, step_ctx: Any) -> list[Any]:
        return snapshot_step_failure(ctx, step_ctx)

    def status(self, ctx: Any) -> dict[str, Any]:
        enabled_flag = enabled()
        wanted = wants_run_capture(getattr(ctx, "script_settings", None))
        capture = active_for_run(int(ctx.run_id))
        if capture is not None and capture.serial == str(ctx.serial):
            return {
                "enabled": enabled_flag,
                "requested": True,
                "active": True,
                "samples": int(capture.samples),
                "interval_s": capture.interval_s,
                "path": str(capture.path) if capture.path is not None else None,
                "size": int(capture.size()),
                "started_at": capture._started_at,
                "ended_at": None,
                "artifact_id": None,
                "error": None,
            }
        return {
            "enabled": enabled_flag,
            "requested": bool(wanted),
            "active": False,
            "samples": 0,
            "interval_s": configured_interval_s(),
            "path": None,
            "size": 0,
            "started_at": None,
            "ended_at": None,
            "artifact_id": None,
            "error": None,
        }


device_state_source = DeviceStateSource()

__all__ = [
    "DeviceStateCapture",
    "DeviceStateError",
    "DeviceStateSampler",
    "DeviceStateSource",
    "active_capture",
    "active_for_run",
    "build_record",
    "configured_interval_s",
    "device_state_source",
    "enabled",
    "latest",
    "owns_capture",
    "parse_batch_output",
    "parse_battery",
    "parse_connectivity",
    "parse_df",
    "parse_foreground_package",
    "parse_getprop",
    "parse_gfxinfo",
    "parse_proxy",
    "parse_settings_bool",
    "sample_once",
    "script_enabled",
    "shutdown_all",
    "snapshot_step_failure",
    "status",
    "wants_run_capture",
]
