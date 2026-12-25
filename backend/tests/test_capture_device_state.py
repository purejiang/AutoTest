"""设备状态采集：多 ROM 解析器、只读批处理、采样会话/单飞/超时、失败快照。

全部使用假 adb（monkeypatch ``_run_adb``），不依赖真机。
"""

from __future__ import annotations

import json
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from sqlalchemy import select

from app import config
from app.capture.collector import RunCaptureContext, StepFailureContext
from app.capture.sources import device_state
from app.db import session_scope
from app.models import Artifact, Run

RAW = """@@MODEL
Xiaomi 15
@@RELEASE
16
@@SDK
36
@@DF
Filesystem     1K-blocks     Used Available Use% Mounted on
/dev/block/dm-5 244000000 180000000 64000000  74% /data
@@AIRPLANE
0
@@MOBILE
1
@@PROXY
null
@@CONN
Active default network: 101
Current Networks:
  NetworkAgentInfo{network{101}  handle{0x1}  ni{WIFI}
    Score{...}
    transports: TRANSPORT_WIFI
  }
@@BATTERY
Current Battery Service state:
  AC powered: false
  USB powered: true
  Wireless powered: false
  status: 2
  level: 86
@@FOCUS
  mCurrentFocus=null
  mCurrentFocus=Window{67b88b4 u0 com.example.shop/com.example.shop.MainActivity}
@@PKG
com.example.shop
@@MEM
Applications Memory Usage (in Kilobytes):
Uptime: 582960118 Realtime: 1136490470

** MEMINFO in pid 1234 [com.example.shop] **
 App Summary
           TOTAL PSS:   219911            TOTAL RSS:   170544       TOTAL SWAP PSS:   64098
"""


class FakeAdb:
    def __init__(
        self,
        stdout: str = RAW,
        code: int = 0,
        *,
        fail: Exception | None = None,
        delay: float = 0.0,
        slow_after: int | None = None,
    ) -> None:
        self.stdout = stdout
        self.code = code
        self.fail = fail
        self.delay = delay
        self.slow_after = slow_after
        self.calls: list[tuple[list[str], float]] = []
        self._lock = threading.Lock()
        self._active = 0
        self.max_active = 0
        self._count = 0

    def __call__(self, args: list[str], timeout_s: float = 15) -> SimpleNamespace:
        with self._lock:
            self._active += 1
            self._count += 1
            self.max_active = max(self.max_active, self._active)
            self.calls.append((list(args), float(timeout_s)))
            count = self._count
        try:
            sleep_for = self.delay
            if self.slow_after is not None and count > self.slow_after:
                sleep_for = max(sleep_for, 1.0)
            if sleep_for:
                time.sleep(sleep_for)
            if self.fail is not None:
                raise self.fail
            return SimpleNamespace(code=self.code, stdout=self.stdout, stderr="")
        finally:
            with self._lock:
                self._active -= 1


@pytest.fixture()
def ds_env(tmp_path, temp_db):
    config.reset_to_defaults()
    config.set_file_layer({"runtime.data_dir": str(tmp_path / "data")})
    device_state.shutdown_all()
    device_state._ACTIVE.clear()
    device_state._LATEST.clear()
    yield tmp_path
    device_state.shutdown_all()
    device_state._ACTIVE.clear()
    device_state._LATEST.clear()
    config.reset_to_defaults()


def _insert_run(run_id: int, serial: str = "device-1") -> None:
    with session_scope() as db:
        db.add(Run(id=run_id, script_name="device-state", device_serial=serial, status="running"))


def _step_ctx(step_result_id: int = 42, step_id: str = "a1", address: str = "1") -> StepFailureContext:
    return StepFailureContext(
        step=SimpleNamespace(id=step_id),
        step_result_id=step_result_id,
        started_iso="2026-12-23T09:00:00.000+00:00",
        address=address,
    )


def _wait_for(predicate, timeout: float = 3.0, message: str = "condition"):
    deadline = time.time() + timeout
    while time.time() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(0.01)
    raise AssertionError(f"timeout waiting for {message}")


# ---------------------------------------------------------------- 解析器：df
def test_parse_df_single_line_and_use_pct_computed_by_host() -> None:
    text = (
        "Filesystem 1K-blocks Used Available Use% Mounted on\n"
        "/dev/block/dm-5 1000 500 250 66% /data\n"
    )
    assert device_state.parse_df(text) == {
        "total_kb": 1000,
        "used_kb": 500,
        "free_kb": 250,
        "use_pct": 67,  # host: 500/(500+250)=66.67 -> 67（忽略设备 66%）
    }


def test_parse_df_round_half_up_and_edge_percent() -> None:
    # 1/(1+199) = 0.5% -> 四舍五入 1
    assert device_state.parse_df("/dev/x 200 1 199 1% /data")["use_pct"] == 1
    assert device_state.parse_df("/dev/x 100 0 100 0% /data")["use_pct"] == 0
    assert device_state.parse_df("/dev/x 100 100 0 100% /data")["use_pct"] == 100


def test_parse_df_multi_rows_prefers_data_even_not_last() -> None:
    text = (
        "Filesystem 1K-blocks Used Available Use% Mounted on\n"
        "/dev/block/dm-5 2000 1200 800 60% /data\n"
        "tmpfs 500 10 490 2% /dev\n"
        "/dev/block/dm-9 9000 1 8999 1% /storage\n"
    )
    parsed = device_state.parse_df(text)
    assert parsed is not None
    assert parsed["total_kb"] == 2000
    assert parsed["used_kb"] == 1200
    assert parsed["free_kb"] == 800
    assert parsed["use_pct"] == 60


def test_parse_df_wrapped_lines_and_falls_back_to_last_data_row() -> None:
    wrapped = (
        "Filesystem     1K-blocks     Used Available Use% Mounted on\n"
        "/dev/block/dm-5\n"
        "               244000000 180000000  64000000  74% /data\n"
        "/dev/block/dm-9\n"
        "               1000 600 400 60% /other\n"
    )
    parsed = device_state.parse_df(wrapped)
    assert parsed is not None
    assert parsed["total_kb"] == 244000000
    assert parsed["used_kb"] == 180000000
    assert parsed["free_kb"] == 64000000
    assert parsed["use_pct"] == 74


def test_parse_df_malformed_or_empty_returns_none() -> None:
    assert device_state.parse_df("") is None
    assert device_state.parse_df("Filesystem 1K-blocks Used Available Use% Mounted on\n") is None
    # 列数不足（只有 2 个数值列）
    assert device_state.parse_df("/dev/block/dm-5 100 60 /data\n") is None
    assert device_state.parse_df("random output without table\n") is None


# ---------------------------------------------------------------- 解析器：connectivity
WIFI_A13 = """Active default network: 101
Current Networks:
  NetworkAgentInfo{network{101}  handle{0xabc}  ni{WIFI}
    transports: TRANSPORT_WIFI
  }
  NetworkAgentInfo{network{102}  handle{0xdef}  ni{CELLULAR}
    transports: TRANSPORT_CELLULAR
  }
"""

ANDROID10_CELLULAR = """Active default network: 100
Current Networks:
  NetworkAgentInfo{network{100}  handle{0x1}  ni{CELLULAR}
    Score{...}
  }
  NetworkAgentInfo{network{100}  handle{0x1}
    transports: TRANSPORT_CELLULAR
  }
"""

ETHERNET_A16 = """Active default network: 105
NetworkAgentInfo{network{105}  handle{0x1}
  transports: TRANSPORT_ETHERNET
  nativeNetwork: ...
}
"""

HARMONY_WIFI = """Active default network: 77
NetworkAgentInfo{network{77}
  ni{Harmony-WiFi}
  TRANSPORT_WIFI
}
"""

VPN = """Active default network: 55
NetworkAgentInfo{network{55}
  transports: TRANSPORT_VPN
}
"""


def test_parse_connectivity_wifi_mobile_ethernet_other_none() -> None:
    assert device_state.parse_connectivity(WIFI_A13) == "wifi"
    assert device_state.parse_connectivity(ANDROID10_CELLULAR) == "mobile"
    assert device_state.parse_connectivity(ETHERNET_A16) == "ethernet"
    assert device_state.parse_connectivity(HARMONY_WIFI) == "wifi"
    assert device_state.parse_connectivity(VPN) == "other"
    assert device_state.parse_connectivity("Active default network: none\n") == "none"
    assert device_state.parse_connectivity("Active default network: 0\n") == "none"


def test_parse_connectivity_missing_or_truncated_degrades() -> None:
    assert device_state.parse_connectivity("") == "unknown"
    assert device_state.parse_connectivity("Current Networks:\n") == "unknown"
    # 有 active id 但没有对应 NetworkAgentInfo
    assert device_state.parse_connectivity("Active default network: 99\n") == "unknown"
    # 被截断且尚未出现 transport：active 块仍在 -> other（不误判成 wifi）
    truncated = "Active default network: 101\nNetworkAgentInfo{network{101}  ni{WIFI}\n"
    assert device_state.parse_connectivity(truncated) == "other"
    # 超长 dumpsys 尾部截断：active 块完整时仍能解析
    long_text = WIFI_A13 + ("\n" + "x" * 200_000)
    assert device_state.parse_connectivity(long_text) == "wifi"


# Android 17 / HyperOS 4 实机格式：NetworkCapabilities 写作 "Transports: WIFI"，
# 块内只有 Score 策略行带 TRANSPORT_PRIMARY（非承载类型），旧字面量不存在。
ANDROID17_WIFI = """Active default network: 156
NetworkAgentInfo{network{156}  handle{0x9e}  ni{WIFI CONNECTED extra: } created=2026-12-25T01:21:54.037Z Score(Policies : TRANSPORT_PRIMARY&EVER_EVALUATED&IS_UNMETERED&IS_VALIDATED ; KeepConnected : 0)  explicitlySelected  lp{{InterfaceName: wlan0 LinkAddresses: [ 192.168.10.87/24 ] DnsAddresses: [ /192.168.2.252 ]}}  nc{[ Transports: WIFI Capabilities: NOT_METERED&INTERNET&NOT_VPN&VALIDATED LinkUpBandwidth>=27724Kbps Specifier: <WifiNetworkAgentSpecifier [WifiConfiguration=, SSID="LN-JSB_5G"]> SignalStrength: -45 OwnerUid: 1000 SSID: "LN-JSB_5G" UnderlyingNetworks: Null]}  factorySerialNumber=9}
  Requests: REQUEST:72 LISTEN:113 total:185
    NetworkRequest [ LISTEN id=5, [ Transports: WIFI Capabilities: INTERNET&NOT_VPN Uid: 1000 ] ]
"""

ANDROID17_CELLULAR = """Active default network: 200
NetworkAgentInfo{network{200}  handle{0x1}  ni{CELLULAR}  Score(Policies : TRANSPORT_PRIMARY&IS_VALIDATED)  lp{{InterfaceName: rmnet_data1}}  nc{[ Transports: CELLULAR Capabilities: INTERNET&VALIDATED&NOT_ROAMING]}  factorySerialNumber=9}
"""

ANDROID17_ETHERNET = """Active default network: 201
NetworkAgentInfo{network{201}  handle{0x2}  ni{ETH}  nc{[ Transports: ETHERNET Capabilities: INTERNET&VALIDATED]}  factorySerialNumber=9}
"""

ANDROID17_VPN = """Active default network: 202
NetworkAgentInfo{network{202}  handle{0x3}  ni{VPN}  Score(Policies : TRANSPORT_PRIMARY)  nc{[ Transports: VPN Capabilities: INTERNET&VALIDATED UnderlyingNetworks: Null]}  factorySerialNumber=9}
"""


def test_parse_connectivity_new_transports_format_android17() -> None:
    assert device_state.parse_connectivity(ANDROID17_WIFI) == "wifi"
    assert device_state.parse_connectivity(ANDROID17_CELLULAR) == "mobile"
    assert device_state.parse_connectivity(ANDROID17_ETHERNET) == "ethernet"
    assert device_state.parse_connectivity(ANDROID17_VPN) == "other"


# ---------------------------------------------------------------- 解析器：其他
def test_parse_settings_bool_variants() -> None:
    assert device_state.parse_settings_bool("1") is True
    assert device_state.parse_settings_bool("1\n") is True
    assert device_state.parse_settings_bool(" true \n") is True
    assert device_state.parse_settings_bool("0\n") is False
    assert device_state.parse_settings_bool("null\n") is False
    assert device_state.parse_settings_bool("") is False
    assert device_state.parse_settings_bool("   \n") is False


def test_parse_battery_charging_variants() -> None:
    ac = "AC powered: true\nUSB powered: false\nWireless powered: false\nlevel: 50\n"
    assert device_state.parse_battery(ac) == {"level": 50, "charging": True}
    usb = "AC powered: false\nUSB powered: true\nWireless powered: false\nlevel: 51\n"
    assert device_state.parse_battery(usb)["charging"] is True
    wireless = "AC powered: false\nUSB powered: false\nWireless powered: true\nlevel: 52\n"
    assert device_state.parse_battery(wireless)["charging"] is True
    idle = "AC powered: false\nUSB powered: false\nWireless powered: false\nstatus: 3\nlevel: 53\n"
    assert device_state.parse_battery(idle) == {"level": 53, "charging": False}
    missing = "Current Battery Service state:\n"
    assert device_state.parse_battery(missing) == {"level": None, "charging": False}
    assert device_state.parse_battery("") == {"level": None, "charging": False}
    bad_level = "AC powered: true\nlevel: 999\n"
    assert device_state.parse_battery(bad_level) == {"level": None, "charging": True}


def test_parse_getprop_and_proxy_variants() -> None:
    assert device_state.parse_getprop("") is None
    assert device_state.parse_getprop(" \n") is None
    assert device_state.parse_getprop("null\n") is None
    assert device_state.parse_getprop("Xiaomi 15\n") == "Xiaomi 15"
    assert device_state.parse_getprop("warning: ignored\nPixel 9\n") == "Pixel 9"
    assert device_state.parse_proxy("null\n") is None
    assert device_state.parse_proxy("") is None
    assert device_state.parse_proxy(":0\n") is None
    assert device_state.parse_proxy("10.0.0.8:8888\n") == "10.0.0.8:8888"


def test_parse_batch_output_and_build_record() -> None:
    sections = device_state.parse_batch_output(RAW)
    assert sections["model"].strip() == "Xiaomi 15"
    assert "TRANSPORT_WIFI" in sections["conn"]
    start = device_state.build_record(RAW, "start")
    assert start["trigger"] == "start"
    assert start["ts"]
    assert start["storage"] == {
        "total_kb": 244000000,
        "used_kb": 180000000,
        "free_kb": 64000000,
        "use_pct": 74,
    }
    assert start["network"] == {
        "type": "wifi",
        "airplane": False,
        "mobile_data": True,
        "proxy": None,
    }
    assert start["battery"] == {"level": 86, "charging": True}
    # v0.5.1：帧率/帧数/卡顿率不再写进 device_state，改由 metrics 源独立采样。
    assert start["app"] == {
        "package": "com.example.shop",
        "pss_kb": 219911,
        "rss_kb": 170544,
    }
    assert "gfxinfo" not in device_state._INTERVAL_BATCH_SCRIPT
    assert "gfxinfo" not in device_state._BATCH_SCRIPT
    assert start["device"] == {"model": "Xiaomi 15", "android": "16", "sdk": 36}
    assert "step_id" not in start

    interval = device_state.build_record(RAW, "interval")
    assert "device" not in interval
    assert "step_id" not in interval
    # 周期采样不算存储；存储只在开始/结束/失败/手动等关键点采集。
    assert interval["storage"] is None
    assert interval["app"]["package"] == "com.example.shop"
    assert interval["app"]["pss_kb"] == 219911
    # 显式要求时仍可解析存储（用于自定义采样）。
    forced = device_state.build_record(RAW, "interval", include_storage=True)
    assert forced["storage"]["used_kb"] == 180000000

    failed = device_state.build_record(
        RAW,
        "step_fail",
        step_id="s1",
        node_address="2",
        step_result_id="77",
    )
    assert "device" not in failed
    assert failed["step_id"] == "s1"
    assert failed["node_address"] == "2"
    assert failed["step_result_id"] == 77
    assert isinstance(failed["step_result_id"], int)


def test_parse_foreground_package_and_meminfo_variants() -> None:
    focus = (
        "  mCurrentFocus=null\n"
        "  mCurrentFocus=Window{67b88b4 u0 com.example.shop/com.example.shop.MainActivity}\n"
        "  mFocusedApp=ActivityRecord{241710515 u0 com.example.shop/.MainActivity t357}\n"
    )
    assert device_state.parse_foreground_package(focus) == "com.example.shop"
    assert device_state.parse_foreground_package(
        "  mFocusedApp=ActivityRecord{1 u0 com.android.systemui/.SystemUI t2}"
    ) == "com.android.systemui"
    assert device_state.parse_foreground_package("mCurrentFocus=null\n") is None
    assert device_state.parse_package_name("com.example.shop\r\n") == "com.example.shop"
    assert device_state.parse_package_name("not a package") is None
    assert device_state.parse_package_name("") is None

    assert device_state.parse_meminfo(
        "App Summary\n"
        "           TOTAL PSS:   219,911            TOTAL RSS:   170,544       TOTAL SWAP PSS:   64098\n"
    ) == {"pss_kb": 219911, "rss_kb": 170544}
    # 旧版 meminfo 只有明细 TOTAL 行时回退到 Pss Total 首列。
    assert device_state.parse_meminfo(
        "                   Pss  Private  Private  SwapPss\n"
        "  TOTAL          123456    1000       20       30\n"
    ) == {"pss_kb": 123456, "rss_kb": None}
    assert device_state.parse_meminfo("No process found for: missing") == {
        "pss_kb": None,
        "rss_kb": None,
    }


def test_interval_batch_excludes_gfxinfo_and_storage_only_baseline_and_manual(
    ds_env, monkeypatch
) -> None:
    adb = FakeAdb(stdout=RAW)
    monkeypatch.setattr(device_state, "_run_adb", adb)
    record = device_state._sample_record("device-1", "interval", 4.0)
    assert record is not None
    assert record["storage"] is None
    assert record["app"] == {
        "package": "com.example.shop",
        "pss_kb": 219911,
        "rss_kb": 170544,
    }
    assert "df -k /data" not in adb.calls[-1][0][3]
    assert "gfxinfo" not in adb.calls[-1][0][3]
    end_sample = device_state._sample_record("device-1", "end", 4.0)
    assert end_sample is not None
    assert end_sample["storage"] is None
    assert "df -k /data" not in adb.calls[-1][0][3]
    assert "gfxinfo" not in adb.calls[-1][0][3]
    manual_sample = device_state._sample_record("device-1", "manual", 4.0)
    assert manual_sample is not None and manual_sample["storage"] is not None
    assert "df -k /data" in adb.calls[-1][0][3]


def test_build_record_missing_sections_degrade() -> None:
    record = device_state.build_record("", "start")
    assert record["storage"] is None
    assert record["network"] == {
        "type": "unknown",
        "airplane": False,
        "mobile_data": False,
        "proxy": None,
    }
    assert record["battery"] == {"level": None, "charging": False}
    assert record["app"] == {
        "package": None,
        "pss_kb": None,
        "rss_kb": None,
    }
    assert record["device"] == {"model": None, "android": None, "sdk": None}
    # 单行 JSON 可序列化
    line = json.dumps(record, ensure_ascii=False)
    assert "\n" not in line
    assert json.loads(line)["trigger"] == "start"


def test_configured_interval_s_clamps(ds_env) -> None:
    assert device_state.configured_interval_s() == 10
    for raw, expected in ((0, 0), (5, 5), (600, 600), (999, 600), (-3, 0)):
        config.set_file_layer(
            {"runtime.data_dir": str(ds_env / "data"), "capture.device_state.interval_s": raw}
        )
        assert device_state.configured_interval_s() == expected


# ---------------------------------------------------------------- 设备状态采样会话
def test_capture_interval_zero_records_only_key_points_and_artifact(ds_env, monkeypatch) -> None:
    _insert_run(1)
    adb = FakeAdb()
    monkeypatch.setattr(device_state, "_run_adb", adb)
    config.set_file_layer(
        {"runtime.data_dir": str(ds_env / "data"), "capture.device_state.interval_s": 0}
    )
    capture = device_state.DeviceStateCapture("device-1", 1).start()
    assert capture.interval_s == 0
    assert len(adb.calls) == 1
    assert adb.calls[0][0][:3] == ["-s", "device-1", "shell"]
    assert adb.calls[0][0][3] == device_state._BATCH_SCRIPT
    assert adb.calls[0][1] == 4.0

    time.sleep(0.08)
    assert len(adb.calls) == 1  # interval=0 无线程周期采样

    assert capture.record_step_fail(_step_ctx(step_result_id=42)) is True
    assert len(adb.calls) == 2
    assert adb.calls[1][1] == 3.0  # 失败快照 3s 超时

    summary = capture.stop()
    assert summary is not None
    assert summary["active"] is False
    assert summary["samples"] == 3
    assert summary["interval_s"] == 0
    assert len(adb.calls) == 3  # end 采样
    assert adb.calls[2][1] == 4.0
    assert device_state.active_for_run(1) is None

    path = Path(str(summary["path"]))
    assert path.parent == config.artifacts_dir() / "device_state"
    assert path.name.startswith("device_state_device-1_") and path.suffix == ".jsonl"
    lines = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]
    assert [line["trigger"] for line in lines] == ["start", "step_fail", "end"]
    assert lines[0]["device"] == {"model": "Xiaomi 15", "android": "16", "sdk": 36}
    assert "device" not in lines[1]
    assert lines[1]["step_id"] == "a1"
    assert lines[1]["node_address"] == "1"
    assert lines[1]["step_result_id"] == 42
    assert isinstance(lines[1]["step_result_id"], int)
    assert "device" not in lines[2]

    with session_scope() as db:
        artifacts = list(db.scalars(select(Artifact).where(Artifact.kind == "device_state")))
    assert len(artifacts) == 1
    row = artifacts[0]
    assert row.run_id == 1
    assert row.step_result_id is None
    assert row.kind == "device_state"
    assert row.name == "device state device-1"
    assert row.path == str(path)
    assert row.size == path.stat().st_size
    assert summary["artifact_id"] == row.id
    meta = row.meta or {}
    for key in (
        "serial",
        "samples",
        "interval_s",
        "started_at",
        "duration_ms",
        "started_by_run",
        "device",
        "last",
    ):
        assert key in meta
    assert meta["serial"] == "device-1"
    assert meta["samples"] == 3
    assert meta["interval_s"] == 0
    assert meta["started_by_run"] is True
    assert meta["device"]["model"] == "Xiaomi 15"
    assert meta["last"]["trigger"] == "end"
    assert meta["duration_ms"] >= 0

    # 重复 stop 幂等：不再采样、不再写 artifact
    again = capture.stop()
    assert again == summary
    assert len(adb.calls) == 3
    with session_scope() as db:
        assert len(list(db.scalars(select(Artifact).where(Artifact.kind == "device_state")))) == 1


def test_capture_interval_thread_singleflight_skips_slow_round(ds_env, monkeypatch) -> None:
    _insert_run(2)
    adb = FakeAdb(delay=0.12)
    monkeypatch.setattr(device_state, "_run_adb", adb)
    capture = device_state.DeviceStateCapture("device-1", 2, interval_s=1)
    capture.interval_s = 0.04  # 测试加速；线程按实际间隔轮询
    capture.start()
    _wait_for(lambda: len(adb.calls) >= 4, timeout=3.0, message="multiple interval samples")
    assert adb.max_active == 1  # 单飞：上一轮未返回时跳过下一轮，不并发 adb
    summary = capture.stop()
    assert summary is not None
    triggers = [
        json.loads(line)["trigger"]
        for line in Path(str(summary["path"])).read_text(encoding="utf-8").splitlines()
    ]
    lines = [
        json.loads(line)
        for line in Path(str(summary["path"])).read_text(encoding="utf-8").splitlines()
    ]
    assert triggers[0] == "start"
    assert "interval" in triggers
    assert triggers[-1] == "end" or "end" in triggers
    assert summary["samples"] >= 2
    # 存储仅开始采样作为基础信息；周期/结束样本不算存储。
    by_trigger = {line["trigger"]: line for line in lines}
    assert by_trigger["start"]["storage"] is not None
    assert any(line["storage"] is None for line in lines if line["trigger"] == "interval")
    assert by_trigger["end"]["storage"] is None
    assert "df -k /data" not in adb.calls[1][0][3]


def test_capture_stop_times_out_join_and_is_idempotent(ds_env, monkeypatch) -> None:
    _insert_run(3)
    adb = FakeAdb(slow_after=1)  # 第 1 次基线快，之后 interval 卡住 1s
    monkeypatch.setattr(device_state, "_run_adb", adb)
    monkeypatch.setattr(device_state, "STOP_JOIN_TIMEOUT_S", 0.05)
    capture = device_state.DeviceStateCapture("device-1", 3, interval_s=1)
    capture.interval_s = 0.02
    capture.start()
    _wait_for(lambda: len(adb.calls) >= 2, timeout=2.0, message="interval adb call start")
    started = time.monotonic()
    summary = capture.stop()
    elapsed = time.monotonic() - started
    assert elapsed < 0.8  # 只等待 join 上限，不阻塞到慢 adb 返回
    assert summary is not None
    assert summary["samples"] >= 1
    assert Path(str(summary["path"])).exists()
    assert device_state.active_for_run(3) is None
    # 等待后台慢采样返回，确认关闭后的追加被丢弃且不抛异常
    time.sleep(0.05)
    assert capture.stop() == summary


def test_capture_baseline_failure_raises_without_empty_artifact(ds_env, monkeypatch) -> None:
    _insert_run(4)
    adb_timeout = FakeAdb(fail=TimeoutError("adb timed out"))
    monkeypatch.setattr(device_state, "_run_adb", adb_timeout)
    capture = device_state.DeviceStateCapture("device-1", 4, interval_s=0)
    with pytest.raises(device_state.DeviceStateError):
        capture.start()
    assert device_state.active_for_run(4) is None
    directory = config.artifacts_dir() / "device_state"
    assert not directory.exists() or not list(directory.glob("*.jsonl"))
    with session_scope() as db:
        assert list(db.scalars(select(Artifact))) == []
    assert device_state.sample_once("device-1") is None

    # 非 0 退出码同样视为失败，不抛出到调用方
    adb_bad = FakeAdb(code=1)
    monkeypatch.setattr(device_state, "_run_adb", adb_bad)
    assert device_state._sample_record("device-1", "interval", 4.0) is None
    assert device_state.sample_once("device-1") is None


def test_sample_once_and_latest_and_disabled(ds_env, monkeypatch) -> None:
    adb = FakeAdb()
    monkeypatch.setattr(device_state, "_run_adb", adb)
    assert device_state.latest("device-1") is None
    record = device_state.sample_once("device-1")
    assert record is not None
    assert record["trigger"] == "manual"
    assert "device" not in record
    assert record["storage"]["used_kb"] == 180000000
    assert record["network"]["type"] == "wifi"
    assert device_state.latest("device-1") == record
    assert "device_state" not in [a.kind for a in _all_artifacts()]
    # latest 返回副本，外部修改不影响最近样本
    record["network"]["type"] = "changed"
    assert device_state.latest("device-1")["network"]["type"] == "wifi"
    assert device_state.status("device-1")["last"]["trigger"] == "manual"
    assert device_state.status("device-1")["active"] is False

    config.set_file_layer(
        {"runtime.data_dir": str(config.data_dir()), "capture.device_state.enabled": False}
    )
    before = len(adb.calls)
    assert device_state.enabled() is False
    assert device_state.sample_once("device-1") is None
    assert len(adb.calls) == before
    assert device_state.wants_run_capture({"device_state": "follow"}) is False
    assert device_state.wants_run_capture({"device_state": "on"}) is True


def _all_artifacts() -> list[Artifact]:
    with session_scope() as db:
        return list(db.scalars(select(Artifact)))


def test_script_enabled_defaults_true_except_explicit_false() -> None:
    assert device_state.script_enabled(None) is True
    assert device_state.script_enabled({}) is True
    assert device_state.script_enabled({"device_state": None}) is True
    assert device_state.script_enabled({"device_state": True}) is True
    assert device_state.script_enabled({"device_state": False}) is False
    assert device_state.script_enabled(SimpleNamespace(device_state=False)) is False
    assert device_state.script_enabled(SimpleNamespace(device_state=None)) is True
    assert device_state.script_enabled(SimpleNamespace()) is True


# ---------------------------------------------------------------- 失败快照 / 采集源
def test_snapshot_appends_step_fail_to_owned_active_capture(ds_env, monkeypatch) -> None:
    _insert_run(5)
    adb = FakeAdb()
    monkeypatch.setattr(device_state, "_run_adb", adb)
    capture = device_state.DeviceStateCapture("device-1", 5, interval_s=0).start()
    ctx = RunCaptureContext(5, "device-1", {"device_state": True}, [])
    artifacts = device_state.snapshot_step_failure(ctx, _step_ctx(step_result_id=88, address="1/2"))
    assert artifacts == []  # 运行级 artifact 已覆盖，不另写节点切片
    assert len(adb.calls) == 2
    summary = capture.stop()
    assert summary is not None
    lines = [
        json.loads(line)
        for line in Path(str(summary["path"])).read_text(encoding="utf-8").splitlines()
    ]
    assert [line["trigger"] for line in lines] == ["start", "step_fail", "end"]
    assert lines[1]["step_result_id"] == 88
    assert isinstance(lines[1]["step_result_id"], int)
    assert lines[1]["step_id"] == "a1"
    assert lines[1]["node_address"] == "1/2"
    assert not (config.artifacts_dir() / "run_5").exists()
    assert len(list(session_artifacts(5))) == 1  # 只有运行级 artifact


def session_artifacts(run_id: int) -> list[Artifact]:
    with session_scope() as db:
        return list(db.scalars(select(Artifact).where(Artifact.run_id == run_id)))


def test_snapshot_fallback_writes_node_slice_without_inserting_row(ds_env, monkeypatch) -> None:
    adb = FakeAdb()
    monkeypatch.setattr(device_state, "_run_adb", adb)
    ctx = RunCaptureContext(6, "device-1", {"device_state": True}, [])
    step_ctx = _step_ctx(step_result_id=91, step_id="s9", address="3")
    artifacts = device_state.snapshot_step_failure(ctx, step_ctx)
    assert len(artifacts) == 1
    row = artifacts[0]
    assert isinstance(row, Artifact)
    assert row.run_id == 6
    assert row.step_result_id == 91
    assert row.kind == "device_state"
    assert row.name == "3_s9-fail-state"
    assert row.meta is not None
    assert row.meta["reason"] == "step_failure"
    assert row.meta["step_id"] == "s9"
    assert row.meta["node_address"] == "3"
    assert row.meta["samples"] == 1
    assert row.meta["derived"] is False
    assert row.meta["capture_owner"] == "none"
    assert row.meta["trigger"] == "step_fail"
    path = Path(row.path)
    assert path.parent == config.artifacts_dir() / "run_6"
    assert path.name.endswith("_step91_3_s9_fail_state.jsonl")
    lines = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]
    assert len(lines) == 1
    assert lines[0]["trigger"] == "step_fail"
    assert lines[0]["step_result_id"] == 91
    assert lines[0]["step_id"] == "s9"
    assert lines[0]["node_address"] == "3"
    assert row.size == path.stat().st_size
    assert session_artifacts(6) == []  # 不落库，由调用方 add_all
    assert adb.calls[0][1] == 3.0
    assert device_state.latest("device-1")["trigger"] == "step_fail"

    # 脚本开关显式关闭 / 总开关关闭：不采样、不写文件
    before = len(adb.calls)
    assert (
        device_state.snapshot_step_failure(
            RunCaptureContext(7, "device-1", {"device_state": False}, []), step_ctx
        )
        == []
    )
    assert len(adb.calls) == before
    config.set_file_layer(
        {"runtime.data_dir": str(config.data_dir()), "capture.device_state.enabled": False}
    )
    assert (
        device_state.snapshot_step_failure(
            RunCaptureContext(7, "device-1", {"device_state": "follow"}, []), step_ctx
        )
        == []
    )
    assert len(adb.calls) == before


def test_source_skips_fake_serial_and_baseline_failure_isolated(ds_env, monkeypatch) -> None:
    called: list[object] = []

    def boom(*args, **kwargs):
        called.append((args, kwargs))
        raise AssertionError("fake-* must not touch host adb")

    monkeypatch.setattr(device_state, "_run_adb", boom)
    source = device_state.DeviceStateSource()
    assert source.start(RunCaptureContext(8, "fake-test", None, [])) is None
    assert called == []
    assert device_state.snapshot_step_failure(
        RunCaptureContext(8, "fake-test", None, []), _step_ctx()
    ) == []
    assert called == []

    # 真实 serial 但基线失败：抛出由 collector 捕获并记 errors
    monkeypatch.setattr(device_state, "_run_adb", FakeAdb(fail=RuntimeError("adb missing")))
    config.set_file_layer(
        {"runtime.data_dir": str(config.data_dir()), "capture.device_state.interval_s": 0}
    )
    with pytest.raises(device_state.DeviceStateError):
        source.start(RunCaptureContext(9, "device-1", {"device_state": True}, []))
    assert device_state.active_for_run(9) is None


def test_parse_battery_includes_temperature_when_present() -> None:
    raw = "  level: 80\n  status: 3\n  temperature: 325\n  USB powered: true\n"
    assert device_state.parse_battery(raw) == {"level": 80, "charging": True, "temperature_c": 32.5}
    # 缺失 temperature 时不写 temperature_c（向后兼容）
    assert device_state.parse_battery("  level: 80\n  status: 3\n") == {"level": 80, "charging": False}
    # 异常值忽略
    assert "temperature_c" not in device_state.parse_battery("  temperature: 9999\n")


def test_device_state_tri_state_overrides_global_default() -> None:
    config.set_file_layer({"capture.device_state.enabled": False})
    assert device_state.wants_run_capture({"device_state": "on"}) is True
    assert device_state.wants_run_capture({"device_state": "follow"}) is False
    config.set_file_layer({"capture.device_state.enabled": True})
    assert device_state.wants_run_capture({"device_state": "off"}) is False
    assert device_state.wants_run_capture({"device_state": "follow"}) is True
