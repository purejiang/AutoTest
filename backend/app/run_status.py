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


# ---------------------------------------------------------------- 脚本「运行结果」桶
# 脚本页的结果筛选 chips 与 facets 计数共用的口径（契约 §7.2）：
# - success：最近一次运行 succeeded；partial：partial；
# - failed：failed / aborted / stopped / interrupted；
# - draft：从未运行；活跃态（queued/running/paused/stopping）不进任何桶，只出现在「全部」。
# 前端 scriptList.scriptRunResultBucket 必须与这里保持一致。
RUN_RESULT_FILTERS: tuple[str, ...] = ("success", "partial", "failed", "draft")
RUN_RESULT_BUCKETS: dict[str, str] = {
    "succeeded": "success",
    "partial": "partial",
    "failed": "failed",
    "aborted": "failed",
    "stopped": "failed",
    "interrupted": "failed",
}


def run_result_bucket(status: str | None) -> str | None:
    """把最近一次运行的状态归到结果桶；status=None（从未运行）→ draft；活跃态 → None。"""
    if status is None:
        return "draft"
    return RUN_RESULT_BUCKETS.get(str(status))


def valid_run_result_filter(value: str | None) -> bool:
    return value is None or value in RUN_RESULT_FILTERS
