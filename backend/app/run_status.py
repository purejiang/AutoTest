"""运行状态常量与中文标签（单一来源）。

后端多处需要判断 active/terminal 状态、生成运行列表/报告标签。此前这些集合散落在
`runner.engine`、`api.runs` 和测试基座里，新增状态（如 partial）时容易漏改。
"""

from __future__ import annotations

ACTIVE_RUN_STATUSES = frozenset({"queued", "running", "paused", "stopping"})

TERMINAL_RUN_STATUSES = frozenset(
    {"succeeded", "partial", "failed", "aborted", "stopped", "interrupted"}
)

RUN_STATUS_LABELS: dict[str, str] = {
    "queued": "排队中",
    "running": "运行中",
    "paused": "已暂停",
    "stopping": "停止中",
    "succeeded": "成功",
    "partial": "部分通过",
    "failed": "失败",
    "aborted": "已中止",
    "stopped": "已停止",
    "interrupted": "已中断",
}


def is_terminal_run_status(status: str | None) -> bool:
    return str(status or "") in TERMINAL_RUN_STATUSES
