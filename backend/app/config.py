"""配置解析：代码默认 < 配置文件 < 环境变量（文件优先，DB 只存运行数据）。

设计要点：
- 全平台单一实现，不按操作系统分支；
- 值全部为"参数/开关"，不做实现切换；
- effective 结果缓存在模块内，写配置文件（write_file_values）或 reload 后失效重算；
- 不存数据库：配置是"人写、要 diff/备份/进 git"的东西，写进 settings 表会变成黑盒；
- 启动项（BOOTSTRAP_KEYS，如数据目录/端口）本就只能在打开数据库前确定，天然属于文件/环境变量；
  它们在首次载入时被冻结，运行中 reload 文件不会改变它们（改了要重启），避免 DB/产物目录分裂。
"""

from __future__ import annotations

import json
import logging
import os
import platform
import shutil
import threading
from pathlib import Path
from typing import Any

_LOCK = threading.RLock()
_FILE_LAYER: dict[str, Any] = {}
_EFFECTIVE: dict[str, Any] | None = None
# 启动项在「首次载入」时冻结：(值, 来源)。运行中 reload 不改它们，改了也等重启。
_BOOTSTRAP_LOCKED: dict[str, tuple[Any, str]] | None = None

# 环境变量层（优先级最高，运维/CI/测试隔离用）
ENV_MAP: dict[str, str] = {
    "AUTOTEST_DATA_DIR": "runtime.data_dir",
    "AUTOTEST_ARTIFACTS_DIR": "runtime.artifacts_dir",
    "AUTOTEST_SCRIPTS_DIR": "runtime.scripts_dir",
    "AUTOTEST_ADB": "adb.path",
    "AUTOTEST_HOST": "server.host",
    "AUTOTEST_PORT": "server.port",
    "AUTOTEST_TOKEN": "security.token",
    "AUTOTEST_SCRCPY_JAR": "scrcpy.jar",
}

# 启动项（bootstrap）：在「打开数据库之前」就必须确定的配置。
# 它们只能来自 代码默认 < 配置文件 < 环境变量，**永远不写进 settings 表**：
# 数据目录就藏着数据库文件本身，把它存进数据库会出现"数据库不在配置值指向的目录里"
# 的自相矛盾状态（DB 在旧目录、artifacts 在新目录），且重启也不会自愈。
BOOTSTRAP_KEYS: frozenset[str] = frozenset(
    {
        "runtime.data_dir",
        "runtime.artifacts_dir",
        "runtime.scripts_dir",
        "runtime.frontend_dir",
        "server.host",
        "server.port",
    }
)

_ENV_BY_KEY: dict[str, str] = {cfg_key: env_key for env_key, cfg_key in ENV_MAP.items()}


def layer_of(key: str) -> str:
    """配置分层：bootstrap = 只走文件/环境变量；runtime = 允许设置页写数据库。"""
    return "bootstrap" if key in BOOTSTRAP_KEYS else "runtime"


def env_var_for(key: str) -> str | None:
    """该 key 对应的环境变量名（没有映射则为 None），用于设置页提示。"""
    return _ENV_BY_KEY.get(key)


def db_writable(key: str) -> bool:
    return key in DEFAULTS and key not in BOOTSTRAP_KEYS

# ---------------------------------------------------------------- defaults
DEFAULTS: dict[str, Any] = {
    "adb.path": "",
    "adb.connect_timeout_s": 20,
    "runtime.data_dir": "",
    "runtime.frontend_dir": "",
    "runtime.artifacts_dir": "",  # 空 = data_dir/artifacts
    "runtime.scripts_dir": "",  # 空 = ~/.autotest/scripts（脚本 JSON 文件的家）
    "engine.poll_interval_ms": 350,
    "engine.default_timeout_ms": 8000,
    # 截图节点专用下限：截图走 adb screencap，大图/高负载设备可能远超默认 8s。
    # 只在节点没有显式 timeout_ms 时生效，仍受 step_max_timeout_ms 限制。
    "engine.screenshot_timeout_ms": 60_000,
    # 脚本三态 screenshot_on_fail / screenshot_each_step 的「跟随设置」默认值。
    "engine.screenshot_on_fail": True,
    "engine.screenshot_each_step": False,
    # 失败截图是旁路证据：主引擎最多等这么久，超时后取消并丢弃，不能阻塞 stop/最终状态。
    "engine.failure_screenshot_timeout_ms": 5_000,
    # 新建脚本的默认停顿初值：只在 create_script 时写入脚本 settings，运行时不兜底
    # （录制转换/复制的脚本保留自己的值，回放节奏不受影响）。
    "engine.default_delay_before_ms": 0,
    "engine.default_delay_after_ms": 0,
    # 新建脚本的默认失败策略初值：重试用尽后的动作，只在 create_script 时写入脚本 settings。
    "engine.default_on_fail": "abort",
    "engine.max_total_ms": 1800_000,
    "engine.max_steps": 2000,
    "engine.step_min_timeout_ms": 100,
    "engine.step_max_timeout_ms": 600_000,
    "engine.pause_abandon_grace_s": 5,
    "scrcpy.jar": "",
    "scrcpy.scale": 85,
    "scrcpy.max_size": 4096,
    # 0 = 不限（跟随设备刷新率），与 scrcpy 的 --max-fps 默认值一致：
    # 限帧是“为了省带宽/省解码”才需要的动作，不该是默认。性能不足时在设置页下调。
    "scrcpy.max_fps": 0,
    "scrcpy.video_bit_rate": 10_000_000,
    "scrcpy.crop": "",
    "recording.click_dump": True,
    "recording.confirm_before_save": True,
    "recording.ring_buffer_ms": 1500,
    "recording.hierarchy_refresh_ms": 500,
    "recording.target_mode": "element",
    "recording.screenshot": True,
    # 录制转脚本时单次操作间隔的保留上限（ms）。人类等加载/看界面可能是十几到几十秒，
    # 旧实现硬截 15s 会让回放提前开点；默认 60s 基本等于不截断。
    "recording.gap_cap_ms": 60_000,
    "recording.video": True,
    "recording.video_size": "original",
    "recording.video_bit_rate": 4_000_000,
    "recording.video_max_minutes": 0,
    "recording.video_min_free_mb": 500,
    "capture.logcat_auto_attach": False,
    "capture.logcat_max_lines": 5000,
    "capture.network.enabled": False,
    # v0.5.0 P2 预留：本期只接受/支持 domain，http 保存校验拒绝且抓包 fail-closed。
    "capture.network.mode": "domain",
    "capture.network.port": 8080,
    # v0.5.0：运行期设备状态只读采样（总开关 + 脚本 settings.device_state 双开）。
    "capture.device_state.enabled": True,
    "capture.device_state.interval_s": 10,
    # v0.5.1：应用渲染帧率（SurfaceFlinger timestats）独立采样间隔；0 = 关闭这部分额外 adb。
    "capture.app_fps.interval_s": 5,
    # v0.5.0：运行结束自动生成报告（不含视频）。
    "report.auto_generate": True,
    "retention.days": 30,
    "retention.report_exclude_video": True,
    "retention.report_max_mb": 500,
    "security.token": "",
    "server.host": "127.0.0.1",
    "server.port": 8787,
}

# 设置页展示白名单（GET /api/settings 渲染顺序）
SETTINGS_SCHEMA: list[dict[str, Any]] = [
    {
        "key": "adb.path",
        "type": "string",
        "title": "ADB 可执行文件",
        "desc": "留空自动探测",
        "help": "默认从 PATH 和常见 SDK 目录探测 adb；也可填绝对路径。",
    },
    {
        "key": "adb.connect_timeout_s",
        "type": "int",
        "title": "ADB 连接超时（秒）",
        "min": 1,
        "max": 120,
        "desc": "连接或重连网络设备的等待上限",
    },
    {
        "key": "runtime.data_dir",
        "type": "string",
        "title": "数据目录",
        "desc": "启动项；改动后需重启",
        "help": "默认 ~/.autotest/data；也可写 ~/.autotest/config.json 或设置环境变量 AUTOTEST_DATA_DIR。",
    },
    {
        "key": "engine.poll_interval_ms",
        "type": "int",
        "title": "轮询间隔（ms）",
        "min": 100,
        "max": 2000,
        "desc": "等待与暂停检查的基础间隔",
    },
    {
        "key": "engine.default_timeout_ms",
        "type": "int",
        "title": "默认节点超时（ms）",
        "min": 500,
        "max": 600000,
        "desc": "节点未单独设置超时时使用",
        "help": "脚本设置里的「默认节点超时」会覆盖此值。",
    },
    {
        "key": "engine.screenshot_timeout_ms",
        "type": "int",
        "title": "截图节点默认超时（ms）",
        "min": 1000,
        "max": 600000,
        "desc": "截图节点未显式设置超时时使用",
        "help": "截图走 adb screencap，大图/高负载设备可能较慢；显式节点超时优先。",
    },
    {
        "key": "engine.screenshot_on_fail",
        "type": "bool",
        "title": "默认失败截图（跟随设置）",
        "desc": "脚本「失败截图」选择「跟随设置」时的默认开关",
        "help": "脚本选「开」或「关」时以脚本为准；节点自身关闭了失败截图的节点仍不截图。",
    },
    {
        "key": "engine.screenshot_each_step",
        "type": "bool",
        "title": "默认每步截图（跟随设置）",
        "desc": "脚本「每步截图」选择「跟随设置」时的默认开关",
        "help": "默认关闭；开启后每个节点执行完补拍截图，脚本选「开」或「关」时以脚本为准。",
    },
    {
        "key": "engine.default_delay_before_ms",
        "type": "int",
        "title": "新建脚本默认执行前停顿（ms）",
        "min": 0,
        "max": 600000,
        "desc": "只影响新建脚本；节点留空时继承脚本默认",
        "help": "录制转换生成的脚本固定写 0，不受此设置影响。",
    },
    {
        "key": "engine.default_delay_after_ms",
        "type": "int",
        "title": "新建脚本默认执行后停顿（ms）",
        "min": 0,
        "max": 600000,
        "desc": "只影响新建脚本；节点留空时继承脚本默认",
        "help": "录制转换生成的脚本固定写 0，不受此设置影响。",
    },
    {
        "key": "engine.default_on_fail",
        "type": "enum",
        "title": "新建脚本默认失败策略",
        "options": [
            {"label": "中止整个运行（abort）", "value": "abort"},
            {"label": "继续下一步（continue）", "value": "continue"},
        ],
        "desc": "重试用尽后的动作；仅新建脚本初值",
        "help": "脚本设置和节点都可以单独覆盖；已有脚本不受影响。",
    },
    {
        "key": "engine.max_total_ms",
        "type": "int",
        "title": "单次运行总时长（ms）",
        "min": 60000,
        "desc": "按活跃时间计，暂停不计入",
    },
    {
        "key": "engine.max_steps",
        "type": "int",
        "title": "步骤总预算",
        "min": 1,
        "max": 100000,
        "desc": "包含重试与 goto 重入",
    },
    {
        "key": "scrcpy.scale",
        "type": "int",
        "title": "按设备长边缩放（%）",
        "min": 50,
        "max": 100,
        "desc": "按设备长边百分比缩放，不放大",
        "help": "实际分辨率在镜像启动时计算。",
    },
    {
        "key": "scrcpy.max_size",
        "type": "int",
        "title": "镜像长边上限（px）",
        "min": 480,
        "max": 4096,
        "desc": "缩放后的长边上限",
        "help": "越高越清晰，越费带宽。",
    },
    {
        "key": "scrcpy.max_fps",
        "type": "int",
        "title": "镜像帧率（fps）",
        "min": 0,
        "max": 240,
        "desc": "0 = 跟随设备刷新率（不限）",
        "help": "只有电脑解码跟不上时才需要限帧；与 scrcpy 默认一致。",
    },
    {
        "key": "scrcpy.video_bit_rate",
        "type": "int",
        "title": "镜像码率（bps）",
        "min": 1_000_000,
        "max": 32_000_000,
        "desc": "越高越清晰，带宽占用越大",
    },
    {
        "key": "scrcpy.crop",
        "type": "string",
        "title": "裁剪区域（w:h:x:y）",
        "desc": "留空不裁剪",
        "help": "格式为 宽:高:x:y。",
    },
    {
        "key": "scrcpy.jar",
        "type": "string",
        "title": "scrcpy-server JAR 路径",
        "desc": "留空使用内置版本",
        "help": "一般无需修改；内置 vendor 版本与设置的 scrcpy 版本匹配。",
    },
    {
        "key": "recording.click_dump",
        "type": "bool",
        "title": "录制前抓取界面层级",
        "desc": "点击定位更准，会多一次层级抓取",
    },
    {
        "key": "recording.confirm_before_save",
        "type": "bool",
        "title": "录制结束显示确认清单",
        "desc": "转脚本前检查节点",
    },
    {
        "key": "recording.screenshot",
        "type": "bool",
        "title": "录制时逐节点截图",
        "desc": "后台采样当前画面，事件发生时挂上最近一帧（操作前画面）",
        "help": "采样用 JPEG 在后台线程执行，不阻塞触摸录制；事件前没有可用帧时该节点显示“暂无截图”，不会拿动作后的画面充数。",
    },
    {
        "key": "recording.target_mode",
        "type": "enum",
        "title": "录制转脚本定位方式",
        "options": [
            {"label": "元素优先（跨设备推荐）", "value": "element"},
            {"label": "坐标（按源分辨率换算）", "value": "point"},
        ],
        "desc": "录制转脚本的默认定位方式",
        "help": "元素优先用文本/资源 id，跨设备最稳；坐标模式会记录源设备分辨率，换机回放按当前屏幕比例换算。",
    },
    {
        "key": "recording.gap_cap_ms",
        "type": "int",
        "title": "录制间隔保留上限（ms）",
        "min": 1000,
        "max": 600_000,
        "desc": "转脚本时单次操作间隔最多保留多久",
        "help": "录制时等待加载/结算的长间隔按原值还原；超过该上限才截断，并在节点描述里注明。回放按「上一动作起点」锚定节奏，节点自身耗时不会累积成滞后。",
    },
    {
        "key": "recording.video",
        "type": "bool",
        "title": "录制时同时录屏",
        "desc": "设备端 screenrecord；可回放",
        "help": "内部按约 170s 分段，用户看到的是一条连续时间轴；默认不限总时长，磁盘不足时自动停止录屏。",
    },
    {
        "key": "recording.video_size",
        "type": "enum",
        "title": "录屏分辨率（长边）",
        "options": [
            {"label": "原始（不缩放）", "value": "original"},
            {"label": "长边 1920px", "value": "1920"},
            {"label": "长边 1280px", "value": "1280"},
            {"label": "长边 960px", "value": "960"},
        ],
        "desc": "设备端按长边等比缩放；原始 = 不缩放",
        "help": "由 screenrecord --size 缩放（保持比例、偶数尺寸）；降低分辨率可在低码率下保持清晰，但文件大小主要由码率决定。",
    },
    {
        "key": "recording.video_bit_rate",
        "type": "int",
        "title": "录屏码率（bps）",
        "min": 1_000_000,
        "max": 20_000_000,
        "desc": "默认 4 Mbps，约 30MB/分钟",
        "help": "文件大小 ≈ 码率 × 时长：2Mbps 约 15MB/分钟；可配合「录屏分辨率」使用。",
    },
    {
        "key": "recording.video_max_minutes",
        "type": "int",
        "title": "录屏总时长上限（分钟）",
        "min": 0,
        "max": 600,
        "desc": "0 = 不限",
        "help": "达到上限只停止录屏，录制事件继续。",
    },
    {
        "key": "recording.video_min_free_mb",
        "type": "int",
        "title": "录屏最低磁盘剩余（MB）",
        "min": 50,
        "max": 100_000,
        "desc": "低于该值自动停止录屏",
    },
    {
        "key": "capture.logcat_auto_attach",
        "type": "bool",
        "title": "允许采集 logcat",
        "desc": "总开关；关闭时脚本和控制台都置灰",
        "help": "开启后脚本里可勾选本次采集，也可在控制台手动开始。",
    },
    {
        "key": "capture.network.enabled",
        "type": "bool",
        "title": "允许网络域名抓包",
        "desc": "总开关；只记录 host/port",
        "help": "开启后脚本里可勾选本次抓取，也可在控制台手动开始；不抓 Header 与正文。",
    },
    {
        "key": "capture.network.port",
        "type": "int",
        "title": "域名抓包端口",
        "min": 1024,
        "max": 65535,
        "desc": "本机代理监听端口",
        "help": "默认 8080；被占用时修改。",
    },
    {
        "key": "capture.network.mode",
        "type": "enum",
        "title": "抓包模式",
        "options": [{"label": "域名模式（domain）", "value": "domain"}],
        "desc": "本期仅支持域名模式",
        "help": "域名模式只记录 host/port/scheme 与连接结果/耗时，不解密 HTTPS；全量 HTTP 抓包（http）为后续版本预留，本期不可用。",
    },
    {
        "key": "capture.device_state.enabled",
        "type": "bool",
        "title": "允许采集设备状态",
        "desc": "总开关；只读采样网络/应用内存/电量与温度（存储仅开始采样基础信息），并联动应用与镜像帧率指标",
        "help": "默认开启。关闭后脚本的设备状态开关置灰，运行与手动采样都不执行额外 adb 采样，也不写运行帧率指标。",
    },
    {
        "key": "capture.device_state.interval_s",
        "type": "int",
        "title": "设备状态采样间隔（秒）",
        "min": 0,
        "max": 600,
        "desc": "0 = 仅在开始/结束/失败时采样",
        "help": "默认每 10 秒一次批量只读 adb shell；存储作为设备基础信息仅开始/手动采样（周期/结束/失败不算存储）；上一次未返回则跳过本轮。",
    },
    {
        "key": "capture.app_fps.interval_s",
        "type": "int",
        "title": "应用渲染帧率采样间隔（秒）",
        "min": 0,
        "max": 300,
        "desc": "0 = 关闭这部分额外 adb；镜像输出帧率仍按 1 秒只读内存计数",
        "help": "默认每 5 秒读一次 SurfaceFlinger timestats 统计前台应用渲染帧率与慢帧占比（运行开始开启、结束关闭）；与 device_state 同开同关。镜像输出帧率不受此值影响。",
    },
    {
        "key": "retention.days",
        "type": "int",
        "title": "运行保留天数",
        "min": 1,
        "max": 3650,
        "desc": "清理超过该天数的运行与产物",
    },
    {
        "key": "retention.report_exclude_video",
        "type": "bool",
        "title": "报告中排除视频",
        "desc": "减小报告体积",
        "help": "报告 zip 里不包含录屏视频。",
    },
    {
        "key": "report.auto_generate",
        "type": "bool",
        "title": "运行结束后自动生成报告",
        "desc": "默认开启；自动报告不含视频",
        "help": "在设备释放后同步生成（不含视频）；生成失败只记录 report_failed 事件，不影响运行终态与设备释放。",
    },
    {
        "key": "retention.report_max_mb",
        "type": "int",
        "title": "报告体积上限（MB）",
        "min": 1,
        "max": 4096,
        "desc": "超过时排除大文件",
        "help": "按报告体积上限排除视频等大文件。",
    },
    {
        "key": "security.token",
        "type": "string",
        "title": "访问令牌",
        "desc": "留空不校验",
        "help": "对外暴露服务时建议设置并重启后端。",
    },
]


def home_dir() -> Path:
    return Path.home() / ".autotest"


def default_display(key: str) -> str | None:
    """设置项“空值默认”的可读展示（给前端占位符用，不触发 mkdir）。

    只处理空字符串代表“用默认”的项；数字/枚举默认值前端自己展示。
    """
    if key == "runtime.data_dir":
        return str(home_dir() / "data")
    if key == "adb.path":
        try:
            return find_adb() or "自动探测"
        except Exception:  # pragma: no cover - 探测失败不影响设置页
            return "自动探测"
    if key == "scrcpy.jar":
        return "内置版本"
    if key == "scrcpy.crop":
        return "不裁剪"
    if key == "security.token":
        return "不校验"
    return None


def config_file_path() -> Path:
    env = os.getenv("AUTOTEST_CONFIG")
    if env:
        return Path(env).expanduser()
    return home_dir() / "config.json"


def variables_file_path() -> Path:
    """根变量文件：默认与 config.json 同目录，可用 AUTOTEST_VARIABLES 单独指定。"""
    env = os.getenv("AUTOTEST_VARIABLES")
    if env:
        return Path(env).expanduser()
    return config_file_path().parent / "variables.json"


def platform_name() -> str:
    return platform.system().lower()  # darwin / windows / linux


# ---------------------------------------------------------------- layers
def _flatten(data: dict[str, Any], prefix: str = "") -> dict[str, Any]:
    out: dict[str, Any] = {}
    for key, value in data.items():
        full = f"{prefix}{key}"
        if isinstance(value, dict) and value:
            out.update(_flatten(value, f"{full}."))
        else:
            out[full] = value
    return out


def load_file_layer(path: Path | None = None) -> dict[str, Any]:
    p = path or config_file_path()
    if not p.exists():
        return {}
    try:
        raw = json.loads(p.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    if not isinstance(raw, dict):
        return {}
    return _migrate_legacy_keys(_flatten(raw))


def _migrate_legacy_keys(layer: dict[str, Any]) -> dict[str, Any]:
    """把旧的三态抓包开关映射成新 bool；新键已存在时以新键为准。"""
    mode = layer.pop("capture.network.mode", None)
    if mode is not None:
        normalized = str(mode).strip().lower()
        if normalized in {"off", "manual", "run"}:
            # 旧三态 mode（off/manual/run）→ enabled；新 mode（domain/http）原样保留。
            if "capture.network.enabled" not in layer:
                layer["capture.network.enabled"] = normalized != "off"
        else:
            layer["capture.network.mode"] = str(mode)
    return layer


def _coerce(key: str, value: Any) -> Any:
    default = DEFAULTS.get(key, None)
    if value is None:
        return default
    if isinstance(default, bool):
        if isinstance(value, str):
            return value.strip().lower() in ("1", "true", "yes", "on")
        return bool(value)
    if isinstance(default, int) and not isinstance(default, bool):
        try:
            return int(value)
        except (TypeError, ValueError):
            return default
    if isinstance(default, str):
        return str(value)
    return value


def set_file_layer(values: dict[str, Any]) -> None:
    """测试/嵌入用：整层替换文件层（不落盘）。生产写配置走 write_file_values()。"""
    with _LOCK:
        global _FILE_LAYER, _EFFECTIVE
        _FILE_LAYER = dict(values)
        _EFFECTIVE = None


def _read_config_raw() -> dict[str, Any]:
    """严格读取配置文件（嵌套 JSON）。文件缺失 -> {}；非法 JSON -> ValueError。

    写配置前必须严格读：宁可报错拒绝保存，也不能把用户手写的文件覆盖成一片空白。
    """
    path = config_file_path()
    if not path.exists():
        return {}
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ValueError(f"配置文件不是合法 JSON：{path}（{exc}）") from exc
    if not isinstance(raw, dict):
        raise ValueError(f"配置文件顶层必须是 JSON 对象：{path}")
    return raw


def _set_dotted(raw: dict[str, Any], key: str, value: Any) -> None:
    parts = key.split(".")
    node = raw
    for part in parts[:-1]:
        child = node.get(part)
        if not isinstance(child, dict):
            child = {}
            node[part] = child
        node = child
    node[parts[-1]] = value


def _delete_dotted(raw: dict[str, Any], key: str) -> None:
    parts = key.split(".")
    stack: list[tuple[dict[str, Any], str]] = []
    node = raw
    for part in parts[:-1]:
        child = node.get(part)
        if not isinstance(child, dict):
            return
        stack.append((node, part))
        node = child
    node.pop(parts[-1], None)
    # 删掉因为这次删除而变空的面包屑对象（{"engine": {}} 这类残留）
    for parent, part in reversed(stack):
        if isinstance(parent.get(part), dict) and not parent[part]:
            parent.pop(part, None)
        else:
            break


def write_file_values(values: dict[str, Any]) -> Path:
    """把「点号 key -> 值」写进配置文件：None 表示删除该项；原子写 + 立即 reload。

    返回写入的配置文件路径。非法 JSON 抛 ValueError（由 API 层转成 400）。
    """
    with _LOCK:
        raw = _read_config_raw()
        for key, value in values.items():
            if key == "capture.network.enabled":
                # 新开关一旦被保存/清除，就不再保留旧三态 mode，避免删除后旧值把开关重新点亮；
                # v0.5.0 的抓包模式（domain/http）是独立配置，不能被顺手删除。
                current_mode = (
                    raw.get("capture", {}).get("network", {}).get("mode")
                    if isinstance(raw.get("capture"), dict)
                    and isinstance(raw.get("capture", {}).get("network"), dict)
                    else None
                )
                if str(current_mode or "").strip().lower() in {"off", "manual", "run"}:
                    _delete_dotted(raw, "capture.network.mode")
            if value is None:
                _delete_dotted(raw, key)
            else:
                _set_dotted(raw, key, value)
        path = config_file_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.name + ".tmp")
        tmp.write_text(json.dumps(raw, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, path)
    reload_file_layer()
    return path


def _bootstrap_state(layer: dict[str, Any], env: dict[str, Any]) -> dict[str, tuple[Any, str]]:
    state: dict[str, tuple[Any, str]] = {}
    for key in BOOTSTRAP_KEYS:
        if key in env:
            state[key] = (_coerce(key, env[key]), "env")
        elif key in layer:
            state[key] = (_coerce(key, layer[key]), "file")
        else:
            state[key] = (DEFAULTS.get(key), "default")
    return state


def reload_file_layer() -> None:
    """重新读取配置文件。

    启动项（数据目录/端口/host…）在第一次载入时冻结：运行中改它们的文件值不会生效
    （只打一条 warning），否则会出现「DB 还在旧目录、artifacts 已经切到新目录」的分裂状态。
    """
    global _FILE_LAYER, _EFFECTIVE, _BOOTSTRAP_LOCKED
    with _LOCK:
        layer = load_file_layer()
        env = _env_layer()
        state = _bootstrap_state(layer, env)
        if _BOOTSTRAP_LOCKED is None:
            _BOOTSTRAP_LOCKED = state
        else:
            changed = [key for key, (value, _src) in state.items() if value != _BOOTSTRAP_LOCKED[key][0]]
            if changed:
                logging.getLogger("autotest").warning(
                    "检测到启动项变化（%s）：运行中不生效，重启 AutoTest 后生效",
                    ", ".join(sorted(changed)),
                )
            for key in changed:
                state.pop(key, None)
            _BOOTSTRAP_LOCKED.update(state)
        _FILE_LAYER = layer
        _EFFECTIVE = None


def bootstrap_pending_changes() -> list[str]:
    """配置文件/环境变量里的启动项与启动时冻结值不一致的 key（需重启才生效）。"""
    locked = _BOOTSTRAP_LOCKED
    if locked is None:
        return []
    state = _bootstrap_state(load_file_layer(), _env_layer())
    return sorted(key for key, (value, _src) in state.items() if value != locked.get(key, (None, ""))[0])


def _env_layer() -> dict[str, Any]:
    out: dict[str, Any] = {}
    for env_key, cfg_key in ENV_MAP.items():
        raw = os.getenv(env_key)
        if raw is not None and raw != "":
            out[cfg_key] = raw
    return out


def effective() -> dict[str, Any]:
    with _LOCK:
        global _EFFECTIVE
        if _EFFECTIVE is None:
            merged: dict[str, Any] = dict(DEFAULTS)
            # 优先级：defaults < file < env
            for layer in (_FILE_LAYER, _env_layer()):
                for key, value in layer.items():
                    merged[key] = _coerce(key, value) if key in DEFAULTS else value
            # 启动项用启动时冻结的值覆盖（运行中 reload 不得改变它们）
            for key, (value, _source) in (_BOOTSTRAP_LOCKED or {}).items():
                merged[key] = value
            _EFFECTIVE = merged
        return dict(_EFFECTIVE)


def get(key: str, default: Any = None) -> Any:
    return effective().get(key, DEFAULTS.get(key, default))


def source_of(key: str) -> str:
    locked = _BOOTSTRAP_LOCKED
    if key in BOOTSTRAP_KEYS and locked is not None:
        return locked.get(key, (None, "default"))[1]
    if key in _env_layer():
        return "env"
    if key in _FILE_LAYER:
        return "file"
    return "default"


def sources() -> dict[str, str]:
    return {key: source_of(key) for key in DEFAULTS}


def reset_to_defaults() -> None:
    """清空内存层与启动项冻结（测试用）；不改磁盘上的配置文件。"""
    with _LOCK:
        global _FILE_LAYER, _EFFECTIVE, _BOOTSTRAP_LOCKED
        _FILE_LAYER = {}
        _EFFECTIVE = None
        _BOOTSTRAP_LOCKED = None


# ---------------------------------------------------------------- paths
def _expand(path_value: str, fallback: Path) -> Path:
    if not path_value:
        return fallback
    return Path(path_value).expanduser()


def data_dir() -> Path:
    path = _expand(str(get("runtime.data_dir") or ""), home_dir() / "data")
    path.mkdir(parents=True, exist_ok=True)
    return path


def artifacts_dir() -> Path:
    path = _expand(str(get("runtime.artifacts_dir") or ""), data_dir() / "artifacts")
    path.mkdir(parents=True, exist_ok=True)
    return path


def scripts_dir() -> Path:
    """脚本 JSON 的存放目录；默认放在 ~/.autotest/scripts（用户资产，不跟 data_dir 混）。"""
    path = _expand(str(get("runtime.scripts_dir") or ""), home_dir() / "scripts")
    path.mkdir(parents=True, exist_ok=True)
    return path


def db_path() -> Path:
    return data_dir() / "autotest.db"


def reports_dir() -> Path:
    path = data_dir() / "reports"
    path.mkdir(parents=True, exist_ok=True)
    return path


def artifact_url(path: str | Path) -> str | None:
    """产物直链：/artifacts/<相对 artifacts_dir 的路径>（main.py 已挂载静态目录）。"""
    try:
        root = artifacts_dir().resolve()
        rel = Path(path).resolve().relative_to(root)
    except (ValueError, OSError):
        return None
    return f"/artifacts/{rel.as_posix()}"


def static_dir() -> Path:
    return Path(__file__).resolve().parent.parent / "static"


def vendor_dir() -> Path:
    return Path(__file__).resolve().parent.parent / "vendor"


def ensure_dirs() -> None:
    data_dir()
    artifacts_dir()
    reports_dir()


# ---------------------------------------------------------------- adb discovery
def find_adb() -> str:
    configured = str(get("adb.path") or "")
    if configured and Path(configured).exists():
        return configured
    found = shutil.which("adb")
    if found:
        return found
    candidates: list[Path] = []
    system = platform_name()
    if system == "darwin":
        candidates.append(Path.home() / "Library/Android/sdk/platform-tools/adb")
    elif system == "windows":
        local = os.getenv("LOCALAPPDATA") or ""
        if local:
            candidates.append(Path(local) / "Android/Sdk/platform-tools/adb.exe")
        candidates.append(Path("C:/Android/platform-tools/adb.exe"))
    else:
        candidates.append(Path.home() / "Android/Sdk/platform-tools/adb")
        candidates.append(Path("/usr/lib/android-sdk/platform-tools/adb"))
    for candidate in candidates:
        if candidate.exists():
            return str(candidate)
    return "adb"


def env_summary() -> dict[str, Any]:
    return {
        "platform": platform_name(),
        "python": platform.python_version(),
        "data_dir": str(data_dir()),
        "artifacts_dir": str(artifacts_dir()),
        "db_path": str(db_path()),
        "config_file": str(config_file_path()),
        "adb": find_adb(),
    }
