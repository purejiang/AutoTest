"""节点规范查询（只读本地静态数据）。"""

from __future__ import annotations

import copy
from typing import Any

from . import guide_data
from .errors import usage_error


def get_guide(node_type: str | None = None) -> dict[str, Any]:
    if node_type is None:
        return copy.deepcopy(guide_data.GUIDE)
    cleaned = str(node_type).strip()
    if not cleaned:
        raise usage_error("node_type 不能为空")
    guide = guide_data.node_guide(cleaned)
    if guide is None:
        raise usage_error(
            f"未知节点类型：{cleaned}",
            {"allowed": list(guide_data.NODE_TYPES)},
        )
    return copy.deepcopy(guide)
