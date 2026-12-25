"""运行报表读取接口（v0.5.1，契约 §7.5.1）。"""

from __future__ import annotations

from fastapi import APIRouter, Query

from ..api_schemas import RunTimelineOut
from ..report import query

router = APIRouter(prefix="/api")


@router.get("/runs/{run_id}/timeline", response_model=RunTimelineOut)
def get_run_timeline(
    run_id: int,
    from_ts: str | None = Query(None, alias="from", description="起始时间（UTC ISO）"),
    to_ts: str | None = Query(None, alias="to", description="结束时间（UTC ISO，半开）"),
    layers: str | None = Query(None, description="逗号分隔的层名"),
    buckets: int | None = Query(None, ge=2, le=2000, description="曲线降采样桶数"),
    logcat_limit: int = Query(200, ge=1, le=1000),
    logcat_cursor: str | None = Query(None),
    logcat_q: str | None = Query(None, description="日志搜索高亮词"),
    network_limit: int = Query(200, ge=1, le=1000),
    network_cursor: str | None = Query(None),
    network_host: str | None = Query(None),
    network_result: str | None = Query(None),
    kind: str | None = Query(None, description="选中类型 step|bucket|context|custom|full"),
) -> dict:
    """读取一次已结束运行的报表数据：指标曲线、步骤区间与时间窗证据。"""
    return query.query_timeline(
        run_id,
        from_ts=from_ts,
        to_ts=to_ts,
        layers=layers,
        buckets=buckets,
        logcat_limit=logcat_limit,
        logcat_cursor=logcat_cursor,
        logcat_q=logcat_q,
        network_limit=network_limit,
        network_cursor=network_cursor,
        network_host=network_host,
        network_result=network_result,
        kind=kind,
    )
