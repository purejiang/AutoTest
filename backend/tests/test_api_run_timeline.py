"""v0.5.1 运行报表接口 GET /api/runs/{run_id}/timeline。"""

from __future__ import annotations

import tests.test_core_support as support
from app.report import query
from tests.test_report_query import T, seed_timeline_run

core_client = support.core_client


def test_timeline_endpoint_not_found_and_unfinished_conflict(core_client) -> None:
    query.invalidate()
    assert core_client.get("/api/runs/99999/timeline").status_code == 404
    support.insert_run(201, status="running")
    resp = core_client.get("/api/runs/201/timeline")
    assert resp.status_code == 409
    assert resp.json()["error"]["code"] == "CONFLICT"
    assert resp.json()["error"]["details"]["status"] == "running"


def test_timeline_endpoint_returns_all_layers_and_respects_params(core_client) -> None:
    query.invalidate()
    seed_timeline_run(202)
    resp = core_client.get("/api/runs/202/timeline")
    assert resp.status_code == 200
    body = resp.json()
    assert body["run"]["id"] == 202
    assert body["selection"]["kind"] == "full"
    assert set(body["layers"]) == {
        "app_fps",
        "mirror_fps",
        "device_state",
        "network",
        "logcat",
        "screenshots",
        "events",
    }
    assert body["layers"]["app_fps"]["state"] == "available"
    assert "app_fps" in body["series"] and "mirror_fps" in body["series"]
    assert body["evidence"]["network"]["total"] == 3

    win = core_client.get(
        "/api/runs/202/timeline",
        params={
            "from": T(10),
            "to": T(30),
            "layers": "metrics,logcat,network",
            "buckets": 10,
            "kind": "bucket",
            "logcat_limit": 1,
            "network_host": "api.example",
        },
    )
    assert win.status_code == 200
    data = win.json()
    assert data["selection"] == {
        "start": T(10),
        "end": T(30),
        "kind": "bucket",
        "step_id": None,
        "clipped": False,
    }
    assert data["evidence"]["logcat"]["total"] == 1
    assert data["evidence"]["logcat"]["next_cursor"] is None
    paged = core_client.get("/api/runs/202/timeline", params={"logcat_limit": 1})
    assert paged.json()["evidence"]["logcat"]["total"] == 2
    assert paged.json()["evidence"]["logcat"]["next_cursor"] == "1"
    assert data["evidence"]["network"]["total"] == 1
    assert data["series"]["app_fps"]["downsampled"] is False
    assert "steps" in data and "nodes" in data

    bad = core_client.get("/api/runs/202/timeline", params={"from": T(40), "to": T(10)})
    assert bad.status_code == 400
    assert bad.json()["error"]["code"] == "INVALID_ARGUMENT"


def test_timeline_endpoint_legacy_run_and_capture_channel(core_client) -> None:
    query.invalidate()
    seed_timeline_run(203, legacy=True)
    resp = core_client.get("/api/runs/203/timeline")
    assert resp.status_code == 200
    body = resp.json()
    assert body["layers"]["app_fps"]["reason"] == "fallback_device_state"
    assert body["evidence"]["logcat"]["coverage"] == "full"
    capture = core_client.get("/api/runs/203/capture")
    assert capture.status_code == 200
    assert "metrics" in capture.json()["channels"]
