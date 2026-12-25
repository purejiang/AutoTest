"""脚本三态开关解析：`follow`（跟随设置/全局默认）、`on`（开启）、`off`（关闭）。

向后兼容：旧脚本存的是布尔值，`True → on`、`False → off`、`None/缺失 → follow`。
全局开关在运行期自动采集里扮演「默认策略」：follow 用全局值，on/off 覆盖；
功能本身不可用（如网络 mode!=domain）时强制不可用。
"""

from __future__ import annotations

from typing import Any

TRI_STATES: tuple[str, str, str] = ("follow", "on", "off")


def normalize_mode(value: Any, *, default: str = "follow") -> str:
    if value is None:
        return default if default in TRI_STATES else "follow"
    if isinstance(value, bool):
        return "on" if value else "off"
    text = str(value).strip().lower()
    if text in TRI_STATES:
        return text
    if text in ("true", "1", "yes"):
        return "on"
    if text in ("false", "0", "no"):
        return "off"
    return default if default in TRI_STATES else "follow"


def resolve_mode(
    value: Any,
    global_default: bool,
    *,
    available: bool = True,
    default: str = "follow",
) -> bool:
    if not available:
        return False
    mode = normalize_mode(value, default=default)
    if mode == "on":
        return True
    if mode == "off":
        return False
    return bool(global_default)


def get_setting(script_settings: Any, key: str, default: Any = None) -> Any:
    if isinstance(script_settings, dict):
        return script_settings.get(key, default)
    if script_settings is not None:
        return getattr(script_settings, key, default)
    return default


__all__ = ["TRI_STATES", "normalize_mode", "resolve_mode", "get_setting"]
