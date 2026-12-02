"""Android resource-id 的规范化/匹配。

元素身份只保留本地 ID，宿主包名不进入选择器：
- ``com.hostA:id/login`` -> ``login``
- ``id/login`` -> ``login``
- ``login`` -> ``login``
- ``android:id/button1`` 保留完整形式：系统命名空间必须保留，避免和 App 自己的 button1 混淆。

匹配一律按本地 ID；不再提供“完整 ID 精确匹配”模式。
"""

from __future__ import annotations

from typing import Any


def canonical_resource_id(value: str | None) -> str:
    """返回用于匹配的本地 resource-id。"""
    text = str(value or "").strip()
    if not text:
        return ""
    if text.startswith("android:id/"):
        return text
    if ":id/" in text:
        package, local = text.rsplit(":id/", 1)
        return text if package == "android" else local
    if text.startswith("id/"):
        return text[3:]
    if "/" in text:
        return text.rsplit("/", 1)[-1]
    return text


def resource_id_matches(node_value: str | None, wanted: str | None) -> bool:
    """按本地 ID 比较两个 resource-id。"""
    node = str(node_value or "").strip()
    target = str(wanted or "").strip()
    if not node or not target:
        return False
    return canonical_resource_id(node) == canonical_resource_id(target)


def normalize_target_resource_ids(value: Any) -> Any:
    """原地把脚本/节点里的 resource_id target 规范化为本地 ID。

    递归覆盖 params.target、when 条件树里的 target 等嵌套结构；同时删除历史上短暂出现过的
    ``resource_id_match`` 字段（现在只保留本地匹配）。
    """
    if isinstance(value, dict):
        if value.get("by") == "resource_id" and isinstance(value.get("value"), str):
            value["value"] = canonical_resource_id(value["value"])
            value.pop("resource_id_match", None)
        for item in value.values():
            normalize_target_resource_ids(item)
    elif isinstance(value, list):
        for item in value:
            normalize_target_resource_ids(item)
    return value


__all__ = ["canonical_resource_id", "normalize_target_resource_ids", "resource_id_matches"]
