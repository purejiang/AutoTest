"""兼容 shim：旧路径 ``app.capture.logcat`` 实际解析到 ``app.capture.sources.logcat``。

通过 ``sys.modules`` 别名让旧路径与迁移后的模块是**同一个 module 对象**，因此现有
调用方/测试对模块私有属性（``_spawn_logcat``、``_ACTIVE`` 等）的 monkeypatch 同时
作用于 collector 使用的 sources.logcat。
"""

from __future__ import annotations

import sys

from .sources import logcat as _impl

sys.modules[__name__] = _impl
