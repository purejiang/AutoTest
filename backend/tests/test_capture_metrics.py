"""v0.5.1 运行级指标采集：SurfaceFlinger timestats 应用帧率、镜像输出帧率、缺口与产物格式。"""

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

APP_LAYER = "SurfaceView[com.example.app/com.example.app.MainActivity](BLAST)#101"


def _insert_run(run_id: int, serial: str = "device-1") -> None:
    with session_scope() as db:
        db.add(Run(id=run_id, script_name="capture", device_serial=serial, status="running"))


def _layer_block(
    layer_name: str = APP_LAYER,
    *,
    frames: int | None = 1200,
    average_fps: float | None = 60.0,
    histogram: dict[int, int] | None = None,
) -> str:
    lines = ["layerName = " + layer_name, "packageName = "]
    if frames is not None:
        lines.append(f"totalFrames = {frames}")
    if average_fps is not None:
        lines.append(f"averageFPS = {average_fps:.3f}")
    if histogram is not None:
        buckets = " ".join(f"{ms}ms={count}" for ms, count in sorted(histogram.items()))
        lines += ["present2present histogram is as below:", buckets]
    return "\n".join(lines) + "\n"


def _sf_text(
    blocks: list[str] | None = None,
    *,
    package: str | None = "com.example.app",
    focus: str | None = None,
) -> str:
    if focus is None:
        focus = (
            f"mCurrentFocus=Window{{abc u0 {package}/.MainActivity}}"
            if package
            else "mCurrentFocus=null"
        )
    if blocks is None:
        blocks = [_layer_block(histogram={16: 1170, 33: 20, 50: 10})]
    body = "SurfaceFlinger TimeStats:\nLegacy stats are as follows:\ntotalFrames = 999\n"
    body += "".join(blocks)
    return "\n".join(["@@FOCUS", focus, "@@PKG", package or "", "@@SF", body]) + "\n"


def _points(capture: metrics.MetricsCapture) -> list[dict]:
    return [
        json.loads(line)
        for line in Path(capture.path).read_text(encoding="utf-8").splitlines()
    ]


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
    monkeypatch.setattr(
        metrics, "_run_adb", lambda args, timeout_s=3: CommandResult(0, "", "")
    )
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
    capture._perf = None
    try:
        yield capture
    finally:
        capture.stop()


# ---------------------------------------------------------------- 应用渲染帧率
def test_app_fps_first_sample_uses_average_and_delta(capture_env, monkeypatch):
    adb_calls: list[list[str]] = []
    monkeypatch.setattr(
        metrics,
        "_run_adb",
        lambda args, timeout_s=3: (
            adb_calls.append(list(args))
            or CommandResult(
                0,
                _sf_text(
                    [
                        _layer_block(
                            frames=1200,
                            average_fps=60.3,
                            histogram={16: 1170, 33: 20, 50: 10},
                        )
                    ]
                ),
                "",
            )
        ),
    )

    capture_env._sample_app_fps()
    points = _points(capture_env)
    app = next(p for p in points if p["metric"] == "app_fps")
    jank = next(p for p in points if p["metric"] == "app_janky_pct")
    assert app["value"] == 60.3  # 首点用该层 averageFPS
    assert app["unit"] == "fps"
    assert app["source"] == "surfaceflinger"
    assert app["dims"]["package"] == "com.example.app"
    assert app["dims"]["layer"] == APP_LAYER
    assert app["dims"]["frames"] == 1200
    assert app["dims"]["trigger"] == "interval"
    assert "reason" not in app
    assert jank["value"] == 0.83  # 50ms 桶 10 / totalFrames 1200
    assert jank["unit"] == "%"
    assert jank["ts"] == app["ts"]
    assert jank["dims"] == {"package": "com.example.app", "layer": APP_LAYER}

    # 同层相邻累计帧差：300 frames / 5s = 60 fps
    capture_env._perf = {
        "package": "com.example.app",
        "layers": {APP_LAYER: 1200},
        "layer": APP_LAYER,
        "monotonic": time.monotonic() - 5.0,
    }
    monkeypatch.setattr(
        metrics,
        "_run_adb",
        lambda args, timeout_s=3: CommandResult(
            0,
            _sf_text(
                [
                    _layer_block(
                        frames=1500,
                        average_fps=60.3,
                        histogram={16: 1470, 33: 20, 50: 10},
                    )
                ]
            ),
            "",
        ),
    )
    capture_env._sample_app_fps()
    points = _points(capture_env)
    app2 = [p for p in points if p["metric"] == "app_fps"][-1]
    assert app2["value"] == 60.0
    assert app2["dims"]["frames"] == 1500
    assert len(adb_calls) == 1


def test_app_fps_package_switch_zero_layer_switch_and_gap_reasons(capture_env, monkeypatch):
    # 切应用：不沿用旧包帧差，退回新层 averageFPS。
    capture_env._perf = {
        "package": "com.other.app",
        "layers": {"SurfaceView[com.other.app/.Main](BLAST)#9": 9000},
        "layer": "SurfaceView[com.other.app/.Main](BLAST)#9",
        "monotonic": time.monotonic() - 5.0,
    }
    new_layer = "VRI-com.new.app/com.new.app.MainActivity#201"
    monkeypatch.setattr(
        metrics,
        "_run_adb",
        lambda args, timeout_s=3: CommandResult(
            0,
            _sf_text(
                [_layer_block(new_layer, frames=500, average_fps=55.5, histogram={16: 500})],
                package="com.new.app",
            ),
            "",
        ),
    )
    capture_env._sample_app_fps()
    switched = [p for p in _points(capture_env) if p["metric"] == "app_fps"][-1]
    assert switched["value"] == 55.5
    assert switched["dims"]["package"] == "com.new.app"
    assert switched["dims"]["layer"] == new_layer

    # 同层帧数未增长 → 真实 0 帧（不是缺口）。
    capture_env._perf = {
        "package": "com.new.app",
        "layers": {new_layer: 500},
        "layer": new_layer,
        "monotonic": time.monotonic() - 5.0,
    }
    capture_env._sample_app_fps()
    assert [p for p in _points(capture_env) if p["metric"] == "app_fps"][-1]["value"] == 0.0

    # 同包换层（Activity 重建）→ 新层 averageFPS 兜底。
    rebuilt = "SurfaceView[com.new.app/com.new.app.SecondActivity](BLAST)#202"
    capture_env._perf = {
        "package": "com.new.app",
        "layers": {new_layer: 500},
        "layer": new_layer,
        "monotonic": time.monotonic() - 5.0,
    }
    monkeypatch.setattr(
        metrics,
        "_run_adb",
        lambda args, timeout_s=3: CommandResult(
            0,
            _sf_text(
                [_layer_block(rebuilt, frames=300, average_fps=44.4, histogram={16: 300})],
                package="com.new.app",
            ),
            "",
        ),
    )
    capture_env._sample_app_fps()
    rebuilt_point = [p for p in _points(capture_env) if p["metric"] == "app_fps"][-1]
    assert rebuilt_point["value"] == 44.4
    assert rebuilt_point["dims"]["layer"] == rebuilt

    # 无前台包 → unsupported 缺口点
    monkeypatch.setattr(
        metrics,
        "_run_adb",
        lambda args, timeout_s=3: CommandResult(0, _sf_text([], package=None), ""),
    )
    capture_env._sample_app_fps()
    unsupported = [p for p in _points(capture_env) if p["metric"] == "app_fps"][-1]
    assert unsupported["value"] is None
    assert unsupported["reason"] == "unsupported"

    # 前台包在 dump 中无匹配层 → unsupported 缺口点
    monkeypatch.setattr(
        metrics,
        "_run_adb",
        lambda args, timeout_s=3: CommandResult(
            0,
            _sf_text([_layer_block()], package="com.other.app"),
            "",
        ),
    )
    capture_env._sample_app_fps()
    no_layer = [p for p in _points(capture_env) if p["metric"] == "app_fps"][-1]
    assert no_layer["value"] is None and no_layer["reason"] == "unsupported"

    # 匹配层缺 totalFrames / averageFPS → unsupported 缺口点
    monkeypatch.setattr(
        metrics,
        "_run_adb",
        lambda args, timeout_s=3: CommandResult(
            0,
            _sf_text([_layer_block(frames=None, average_fps=None)], package="com.example.app"),
            "",
        ),
    )
    capture_env._sample_app_fps()
    missing = [p for p in _points(capture_env) if p["metric"] == "app_fps"][-1]
    assert missing["value"] is None and missing["reason"] == "unsupported"

    # adb 命令失败 → sample_failed 缺口点；单源失败不抛出
    monkeypatch.setattr(
        metrics, "_run_adb", lambda args, timeout_s=3: CommandResult(1, "", "adb broken")
    )
    capture_env._sample_app_fps()
    failed = [p for p in _points(capture_env) if p["metric"] == "app_fps"][-1]
    assert failed["value"] is None
    assert failed["reason"] == "sample_failed"
    assert capture_env._errors


def test_parse_timestats_layers_and_package_matching() -> None:
    text = (
        "SurfaceFlinger TimeStats:\n"
        "totalFrames = 999\n"
        "layerName = SurfaceView[com.example.app/com.example.app.MainActivity](BLAST)#101\n"
        "totalFrames = 300\n"
        "averageFPS = 59.500\n"
        "present2present histogram is as below:\n"
        "0ms=0 8ms=10 16ms=280 33ms=5 50ms=5\n"
        "layerName = VRI-com.example.app/com.example.app.MainActivity#102\n"
        "totalFrames = 120\n"
        "layerName = SurfaceView[com.example.app2/com.example.app2.Main]#103\n"
        "totalFrames = 999\n"
        "averageFPS = 30.000\n"
    )
    layers = metrics.parse_timestats_layers(text)
    assert [layer["layer_name"] for layer in layers] == [
        "SurfaceView[com.example.app/com.example.app.MainActivity](BLAST)#101",
        "VRI-com.example.app/com.example.app.MainActivity#102",
        "SurfaceView[com.example.app2/com.example.app2.Main]#103",
    ]
    assert layers[0]["frames"] == 300
    assert layers[0]["average_fps"] == 59.5
    assert layers[0]["histogram"] == {8: 10, 16: 280, 33: 5, 50: 5}
    assert layers[1]["average_fps"] is None and layers[1]["histogram"] == {}
    matched = metrics.select_app_layers(layers, "com.example.app")
    assert [layer["layer_name"] for layer in matched] == [
        layers[0]["layer_name"],
        layers[1]["layer_name"],
    ]
    assert metrics.select_app_layers(layers, None) == []
    assert metrics.slow_frame_pct(layers[0]) == 1.67  # 50ms 桶 5 / 300
    assert metrics.slow_frame_pct({"frames": 0, "histogram": {50: 1}}) is None
    assert metrics.parse_timestats_layers("") == []


def test_timestats_enable_and_disable_wrap_capture(temp_db, monkeypatch) -> None:
    config.set_file_layer(
        {"capture.device_state.enabled": True, "capture.app_fps.interval_s": 5}
    )
    _insert_run(44)
    adb_calls: list[list[str]] = []
    monkeypatch.setattr(
        metrics,
        "_run_adb",
        lambda args, timeout_s=3: (
            adb_calls.append(list(args)) or CommandResult(0, "", "")
        ),
    )
    capture = metrics.MetricsCapture("device-1", 44, app_fps_interval_s=5)
    capture.start()
    assert len(adb_calls) == 1
    assert "--timestats" in adb_calls[0][-1] and "-enable" in adb_calls[0][-1]
    capture.stop()
    assert len(adb_calls) == 2
    assert "--timestats" in adb_calls[1][-1] and "-disable" in adb_calls[1][-1]


# ---------------------------------------------------------------- 镜像输出帧率
def test_mirror_fps_context_no_session_changed_and_not_running(capture_env, monkeypatch):
    from app import mirror

    adb_calls: list = []
    monkeypatch.setattr(metrics, "_run_adb", lambda args, timeout_s=3: adb_calls.append(args))

    monkeypatch.setattr(mirror, "get_session", lambda serial: None)
    capture_env._sample_mirror_fps()
    points = _points(capture_env)
    assert points[-1]["value"] is None and points[-1]["reason"] == "no_session"

    state = {"status": _mirror_status()}
    monkeypatch.setattr(
        mirror, "get_session", lambda serial: SimpleNamespace(status=lambda: state["status"])
    )
    capture_env._sample_mirror_fps()
    points = _points(capture_env)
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
    points = _points(capture_env)
    assert points[-1]["value"] is None and points[-1]["reason"] == "session_changed"
    assert points[-1]["dims"]["session_id"] == "sess-2"

    capture_env._sample_mirror_fps()
    points = _points(capture_env)
    assert points[-1]["value"] == 59.8 and points[-1]["dims"]["session_id"] == "sess-2"

    # 非 running → not_running 缺口点
    state["status"] = _mirror_status(state="error")
    capture_env._sample_mirror_fps()
    points = _points(capture_env)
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
