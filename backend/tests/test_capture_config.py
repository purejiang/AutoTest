"""v0.5.0 配置 / 脚本设置契约：设备状态采样、自动报告与网络模式。"""

from __future__ import annotations

import json

import tests.test_core_support as support
from app import config
from app.schemas import ScriptSettings

core_client = support.core_client


def test_v050_settings_defaults_and_schema(core_client) -> None:
    body = core_client.get("/api/settings").json()
    effective = body["effective"]
    assert effective["capture.device_state.enabled"] is True
    assert effective["capture.device_state.interval_s"] == 10
    assert effective["report.auto_generate"] is True
    assert effective["capture.network.mode"] == "domain"
    schema = {entry["key"]: entry for entry in body["schema"]}
    assert schema["capture.device_state.enabled"]["type"] == "bool"
    assert schema["capture.device_state.enabled"]["default"] is True
    interval = schema["capture.device_state.interval_s"]
    assert (interval["type"], interval["default"], interval["min"], interval["max"]) == (
        "int",
        10,
        0,
        600,
    )
    mode = schema["capture.network.mode"]
    assert mode["type"] == "enum"
    assert mode["default"] == "domain"
    assert [item["value"] for item in mode["options"]] == ["domain"]
    assert schema["report.auto_generate"]["type"] == "bool"
    assert schema["report.auto_generate"]["default"] is True


def test_v050_settings_validation_and_save(core_client) -> None:
    bad_mode = core_client.put("/api/settings", json={"values": {"capture.network.mode": "http"}})
    assert bad_mode.status_code == 422
    assert "可选值" in bad_mode.text
    for bad in (-1, 601, "ten"):
        response = core_client.put(
            "/api/settings",
            json={"values": {"capture.device_state.interval_s": bad}},
        )
        assert response.status_code == 422, bad
    ok = core_client.put(
        "/api/settings",
        json={
            "values": {
                "capture.device_state.enabled": False,
                "capture.device_state.interval_s": 0,
                "report.auto_generate": False,
                "capture.network.mode": "domain",
            }
        },
    )
    assert ok.status_code == 200, ok.text
    saved = json.loads(config.config_file_path().read_text(encoding="utf-8"))
    assert saved["capture"]["device_state"]["enabled"] is False
    assert saved["capture"]["device_state"]["interval_s"] == 0
    assert saved["report"]["auto_generate"] is False
    assert saved["capture"]["network"]["mode"] == "domain"
    effective = ok.json()["effective"]
    assert effective["capture.device_state.enabled"] is False
    assert effective["capture.device_state.interval_s"] == 0
    assert effective["report.auto_generate"] is False


def test_new_network_mode_not_removed_as_legacy(tmp_path) -> None:
    path = tmp_path / "config.json"
    path.write_text(
        json.dumps(
            {
                "capture": {
                    "network": {"mode": "domain", "enabled": True},
                }
            }
        ),
        encoding="utf-8",
    )
    layer = config.load_file_layer(path)
    assert layer["capture.network.mode"] == "domain"
    assert layer["capture.network.enabled"] is True

    legacy = tmp_path / "legacy.json"
    legacy.write_text('{"capture":{"network":{"mode":"run"}}}', encoding="utf-8")
    migrated = config.load_file_layer(legacy)
    assert migrated == {"capture.network.enabled": True}


def test_script_settings_device_state_default_true_and_false_preserved() -> None:
    assert ScriptSettings().device_state is True
    assert ScriptSettings(device_state=None).device_state is True  # type: ignore[arg-type]
    assert ScriptSettings(device_state=False).device_state is False
    assert ScriptSettings(device_state=True).device_state is True
