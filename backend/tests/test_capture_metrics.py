"""v0.5.1 运行级指标采集：应用渲染帧率、镜像输出帧率、缺口点与产物格式。"""

from __future__ import annotations

import json
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

from app import config
from app.android.driver import CommandResult
from app.capture.sources import metrics
from app.db import session_scope
from app.models import Artifact, Run


def _insert_run(run_id: int, serial: str = "device-1") -> None:
    with session_scope() as db:
        db.add(Run(id=run_id, script_name="capture", device_serial=serial, status="running"))


def _gfx_text(frames: int, *, janky: float = 0.5, with_profile: bool = True) -> str:
    now_ns = 10_000_000_000_000
    lines = [
        "@@FOCUS",
        "mCurrentFocus=Window{abc u0 com.example.app/.MainActivity}",
        "@@PKG",
        "com.example.app",
        "@@GFX",
        "Uptime: 10000000",
        f"Total frames rendered: {frames}",
        f"Janky frames: 3 ({janky:.2f}%)",
    ]
    if with_profile:
        lines += ["---PROFILEDATA---", "Flags,IntendedVsync,Vsync,FrameCompleted"]
        for i in range(10):
            stamp = now_ns - (9 - i) * 16_666_667
            lines.append(f"0,{stamp},{stamp},{stamp}")
    return "\n".join(lines) + "\n"


def _mirror_status(**overrides) -> dict:
    data = {
        "serial": "device-1",
        "session_id": "sess-1",
        "state": "running",
        "fps": 59.8,
        "frames": 1200,
        "dropped": 2,
        "max_fps": 60,
        "width": 1080,
        "height": 2400,
        "scale_pct": 100,
        "subscribers": 1,
    }
    data.update(overrides)
    return data


@pytest.fixture()
def capture_env(temp_db, monkeypatch):
    config.set_file_layer(
        {
            "capture.device_state.enabled": True,
            "capture.app_fps.interval_s": 5,
        }
    )
    _insert_run(42)
    capture = metrics.MetricsCapture("device-1", 42, app_fps_interval_s=5)
    capture.start()
    # 停掉后台线程，令手动 _sample_* 的断言完全确定（文件仍可写，teardown 再 stop 落库）。
    capture._stop_event.set()
    for thread in (capture._app_thread, capture._mirror_thread):
        if thread is not None:
            thread.join(timeout=2)
    # 清除启动瞬间后台线程可能写入的点，保证每个用例从空文件开始。
    with capture._file_lock:
        capture._file.seek(0)
        capture._file.truncate()
    capture._samples = 0
    capture._app_fps_samples = 0
    capture._mirror_fps_samples = 0
    capture._errors.clear()
    try:
        yield capture
    finally:
        capture.stop()


# ---------------------------------------------------------------- 应用渲染帧率
def test_app_fps_first_sample_uses_recent_and_same_package_uses_delta(capture_env, monkeypatch):
    adb_calls: list[list[str]] = []
    monkeypatch.setattr(
        metrics,
        "_run_adb",
        lambda args, timeout_s=3: (
            adb_calls.append(list(args)) or CommandResult(0, _gfx_text(1200), "")
        ),
    )

    capture_env._sample_app_fps()
    points = [
        json.loads(line)
        for line in Path(capture_env.path).read_text(encoding="utf-8").splitlines()
    ]
    app = next(p for p in points if p["metric"] == "app_fps")
    jank = next(p for p in points if p["metric"] == "app_janky_pct")
    assert app["value"] == 60.0  # PROFILEDATA 近期窗口 (10-1)/0.15s
    assert app["unit"] == "fps"
    assert app["source"] == "gfxinfo"
    assert app["dims"]["package"] == "com.example.app"
    assert app["dims"]["frames"] == 1200
    assert "reason" not in app
    assert jank["value"] == 0.5 and jank["unit"] == "%"
    assert jank["ts"] == app["ts"]

    # 同包相邻累计帧差：300 frames / 5s = 60 fps
    capture_env._perf = {
        "package": "com.example.app",
        "frames": 1200,
        "monotonic": time.monotonic() - 5.0,
    }
    monkeypatch.setattr(
        metrics, "_run_adb", lambda args, timeout_s=3: CommandResult(0, _gfx_text(1500), "")
    )
    capture_env._sample_app_fps()
    points = [
        json.loads(line)
        for line in Path(capture_env.path).read_text(encoding="utf-8").splitlines()
    ]
    app2 = [p for p in points if p["metric"] == "app_fps"][-1]
    assert app2["value"] == 60.0
    assert app2["dims"]["frames"] == 1500
    assert len(adb_calls) == 1


def test_app_fps_package_switch_zero_and_gap_reasons(capture_env, monkeypatch):
    # 切应用：不能用旧应用 frames 求差，退回 fps_recent。
    capture_env._perf = {
        "package": "com.other.app",
        "frames": 9000,
        "monotonic": time.monotonic() - 5.0,
    }
    monkeypatch.setattr(
        metrics,
        "_run_adb",
        lambda args, timeout_s=3: CommandResult(
            0,
            _gfx_text(2000).replace("com.example.app", "com.new.app"),
            "",
        ),
    )
    capture_env._sample_app_fps()
    points = [
        json.loads(line)
        for line in Path(capture_env.path).read_text(encoding="utf-8").splitlines()
    ]
    switched = [p for p in points if p["metric"] == "app_fps"][-1]
    assert switched["value"] == 60.0
    assert switched["dims"]["package"] == "com.new.app"

    # 真实 0 帧必须写成 0，不是 null（无 PROFILEDATA 时 frames=0 → fps_recent=0.0）。
    monkeypatch.setattr(
        metrics,
        "_run_adb",
        lambda args, timeout_s=3: CommandResult(
            0, _gfx_text(0, with_profile=False), ""
        ),
    )
    capture_env._sample_app_fps()
    points = [
        json.loads(line)
        for line in Path(capture_env.path).read_text(encoding="utf-8").splitlines()
    ]
    assert [p for p in points if p["metric"] == "app_fps"][-1]["value"] == 0.0

    # gfxinfo 空 / 无前台包 → unsupported 缺口点
    monkeypatch.setattr(
        metrics, "_run_adb", lambda args, timeout_s=3: CommandResult(0, "", "")
    )
    capture_env._sample_app_fps()
    points = [
        json.loads(line)
        for line in Path(capture_env.path).read_text(encoding="utf-8").splitlines()
    ]
    unsupported = [p for p in points if p["metric"] == "app_fps"][-1]
    assert unsupported["value"] is None
    assert unsupported["reason"] == "unsupported"

    # adb 命令失败 → sample_failed 缺口点；单源失败不抛出
    monkeypatch.setattr(
        metrics, "_run_adb", lambda args, timeout_s=3: CommandResult(1, "", "adb broken")
    )
    capture_env._sample_app_fps()
    points = [
        json.loads(line)
        for line in Path(capture_env.path).read_text(encoding="utf-8").splitlines()
    ]
    failed = [p for p in points if p["metric"] == "app_fps"][-1]
    assert failed["value"] is None
    assert failed["reason"] == "sample_failed"
    assert capture_env._errors


# ---------------------------------------------------------------- 镜像输出帧率
def test_mirror_fps_context_no_session_changed_and_not_running(capture_env, monkeypatch):
    from app import mirror

    adb_calls: list = []
    monkeypatch.setattr(metrics, "_run_adb", lambda args, timeout_s=3: adb_calls.append(args))

    monkeypatch.setattr(mirror, "get_session", lambda serial: None)
    capture_env._sample_mirror_fps()
    points = [
        json.loads(line)
        for line in Path(capture_env.path).read_text(encoding="utf-8").splitlines()
    ]
    assert points[-1]["value"] is None and points[-1]["reason"] == "no_session"

    state = {"status": _mirror_status()}
    monkeypatch.setattr(
        mirror, "get_session", lambda serial: SimpleNamespace(status=lambda: state["status"])
    )
    capture_env._sample_mirror_fps()
    points = [
        json.loads(line)
        for line in Path(capture_env.path).read_text(encoding="utf-8").splitlines()
    ]
    active = points[-1]
    assert active["value"] == 59.8
    assert active["unit"] == "fps" and active["source"] == "mirror"
    assert active["dims"]["session_id"] == "sess-1"
    assert active["dims"]["max_fps"] == 60
    assert active["dims"]["subscribers"] == 1
    assert active["dims"]["dropped"] == 2

    # 镜像会话重启 → 显式缺口点
    state["status"] = _mirror_status(session_id="sess-2")
    capture_env._sample_mirror_fps()
    points = [
        json.loads(line)
        for line in Path(capture_env.path).read_text(encoding="utf-8").splitlines()
    ]
    assert points[-1]["value"] is None and points[-1]["reason"] == "session_changed"
    assert points[-1]["dims"]["session_id"] == "sess-2"

    capture_env._sample_mirror_fps()
    points = [
        json.loads(line)
        for line in Path(capture_env.path).read_text(encoding="utf-8").splitlines()
    ]
    assert points[-1]["value"] == 59.8 and points[-1]["dims"]["session_id"] == "sess-2"

    # 非 running → not_running 缺口点
    state["status"] = _mirror_status(state="error")
    capture_env._sample_mirror_fps()
    points = [
        json.loads(line)
        for line in Path(capture_env.path).read_text(encoding="utf-8").splitlines()
    ]
    assert points[-1]["value"] is None and points[-1]["reason"] == "not_running"
    # 镜像帧率只读内存，绝不触发 adb。
    assert adb_calls == []


# ---------------------------------------------------------------- 产物 / 开关
def test_metrics_artifact_format_and_interval_zero_disables_adb(temp_db, monkeypatch):
    from app import mirror

    monkeypatch.setattr(mirror, "get_session", lambda serial: None)
    adb_calls: list = []
    monkeypatch.setattr(metrics, "_run_adb", lambda args, timeout_s=3: adb_calls.append(args))
    config.set_file_layer({"capture.device_state.enabled": True, "capture.app_fps.interval_s": 0})
    _insert_run(43)
    assert metrics.configured_app_fps_interval_s() == 0
    assert metrics.metrics_source.wants({"device_state": True}) is True

    capture = metrics.MetricsCapture("device-1", 43, app_fps_interval_s=0)
    capture.start()
    assert capture._app_thread is None
    assert capture._mirror_thread is not None
    result = capture.stop()
    assert adb_calls == []
    assert result["app_fps_samples"] == 0
    assert result["app_fps_interval_s"] == 0
    assert result["mirror_fps_interval_s"] == 1
    with session_scope() as db:
        row = db.get(Artifact, result["artifact_id"])
        assert row is not None and row.kind == "metrics"
        assert row.meta["samples"] >= 1
        assert row.meta["errors"] == []
        assert row.meta["app_fps_interval_s"] == 0
    points = [
        json.loads(line) for line in Path(result["path"]).read_text(encoding="utf-8").splitlines()
    ]
    assert points and all(p["metric"] == "mirror_fps" for p in points)
    assert points[0]["reason"] == "no_session"

    config.set_file_layer({"capture.device_state.enabled": False})
    assert metrics.metrics_source.wants({"device_state": "follow"}) is False
    assert metrics.metrics_source.wants({"device_state": "off"}) is False
    assert metrics.metrics_source.wants({"device_state": "on"}) is True


def test_configured_app_fps_interval_clamps(temp_db) -> None:
    assert metrics.configured_app_fps_interval_s() == 5
    config.set_file_layer({"capture.app_fps.interval_s": 999})
    assert metrics.configured_app_fps_interval_s() == 300
    config.set_file_layer({"capture.app_fps.interval_s": -1})
    assert metrics.configured_app_fps_interval_s() == 0
