"""v0.5.0 采集 API：运行采集状态与设备状态手动采样（FakeDriver/假 adb）。"""

from __future__ import annotations

from pathlib import Path

import tests.test_core_support as support
from app import config
from app.capture import collector
from app.capture.sources import device_state
from app.db import session_scope
from app.models import Artifact, now_iso

core_client = support.core_client
fake_driver = support.fake_driver


def test_run_capture_endpoint_not_found_and_empty_channels(core_client) -> None:
    collector.reset_for_tests()
    assert core_client.get("/api/runs/99999/capture").status_code == 404

    support.insert_run(77, status="failed")
    body = core_client.get("/api/runs/77/capture").json()
    assert body["run_id"] == 77
    assert body["serial"] == "fake-1"
    assert body["active"] is False
    assert set(body["channels"]) == {"logcat", "network", "device_state", "metrics"}
    for name, channel in body["channels"].items():
        assert channel["requested"] is False, name
        assert channel["active"] is False, name
        assert channel["path"] is None, name
        assert channel["size"] == 0, name
    assert body["channels"]["logcat"]["lines"] == 0
    assert body["channels"]["network"]["domain_count"] == 0
    assert body["channels"]["network"]["record_count"] == 0
    assert body["channels"]["device_state"]["samples"] == 0
    assert body["channels"]["metrics"]["samples"] == 0
    assert body["channels"]["metrics"]["app_fps_samples"] == 0
    assert body["channels"]["metrics"]["mirror_fps_samples"] == 0


def test_run_capture_endpoint_reconstructs_from_artifacts(core_client, tmp_path: Path) -> None:
    collector.reset_for_tests()
    support.insert_run(78, status="failed")
    network_path = tmp_path / "network.jsonl"
    network_path.write_text('{"host":"api.example.com"}\n', encoding="utf-8")
    with session_scope() as db:
        db.add(
            Artifact(
                run_id=78,
                kind="network",
                name="network fake-1",
                path=str(network_path),
                size=network_path.stat().st_size,
                meta={
                    "serial": "fake-1",
                    "mode": "domain",
                    "format": "jsonl",
                    "port": 8080,
                    "domain_count": 3,
                    "record_count": 7,
                    "started_at": now_iso(),
                },
                created_at=now_iso(),
            )
        )
    body = core_client.get("/api/runs/78/capture").json()
    network = body["channels"]["network"]
    assert network["requested"] is True
    assert network["active"] is False
    assert network["domain_count"] == 3
    assert network["record_count"] == 7
    assert network["path"] == str(network_path)
    assert network["size"] == network_path.stat().st_size
    # 没采集过的通道仍为 requested=false
    assert body["channels"]["logcat"]["requested"] is False
    assert body["channels"]["device_state"]["requested"] is False


def test_device_state_manual_api_disabled_and_empty_latest(core_client, monkeypatch) -> None:
    monkeypatch.setattr(device_state, "_LATEST", {})
    monkeypatch.setattr(device_state, "enabled", lambda: False)
    _ = fake_driver("fake-1")

    latest = core_client.get("/api/devices/fake-1/state")
    assert latest.status_code == 200
    assert latest.json() == {"ok": True, "serial": "fake-1", "enabled": False, "sample": None}

    response = core_client.post("/api/devices/fake-1/state")
    assert response.status_code == 400
    error = response.json()["error"]
    assert error["code"] == "UNSUPPORTED"
    assert error["details"]["setting"] == "capture.device_state.enabled"


def test_device_state_manual_api_sample_and_latest(core_client, monkeypatch) -> None:
    monkeypatch.setattr(device_state, "_LATEST", {})
    monkeypatch.setattr(device_state, "enabled", lambda: True)
    sample = {
        "ts": now_iso(),
        "trigger": "manual",
        "storage": {"total_kb": 100, "used_kb": 60, "free_kb": 40, "use_pct": 60},
        "network": {"type": "wifi", "airplane": False, "mobile_data": True, "proxy": None},
        "battery": {"level": 80, "charging": False},
    }
    calls: list[str] = []

    def fake_sample(serial: str, timeout_s: float = 4.0):
        calls.append(serial)
        device_state._remember_latest(serial, sample)
        return dict(sample)

    monkeypatch.setattr(device_state, "sample_once", fake_sample)
    _ = fake_driver("fake-1")
    response = core_client.post("/api/devices/fake-1/state")
    assert response.status_code == 200, response.text
    assert calls == ["fake-1"]
    assert response.json() == {"ok": True, "serial": "fake-1", "enabled": True, "sample": sample}

    latest = core_client.get("/api/devices/fake-1/state").json()
    assert latest["enabled"] is True
    assert latest["sample"] == sample


def test_device_state_manual_api_device_unavailable(core_client, monkeypatch) -> None:
    monkeypatch.setattr(device_state, "enabled", lambda: True)
    monkeypatch.setattr(device_state, "sample_once", lambda serial, timeout_s=4.0: None)
    _ = fake_driver("fake-1")
    response = core_client.post("/api/devices/fake-1/state")
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "DEVICE_UNAVAILABLE"


def test_device_state_defaults_exposed_in_settings(core_client) -> None:
    settings = core_client.get("/api/settings").json()["effective"]
    assert settings["capture.device_state.enabled"] is True
    assert config.get("capture.device_state.interval_s") == 10
