"""录制视频分段/磁盘保护/删除安全（Fake ScreenRecorder）。"""

from __future__ import annotations

import time
from pathlib import Path

import pytest

from app import config
from app.recorder import video as video_mod


class FakeScreenRecorder:
    instances: list[FakeScreenRecorder] = []

    def __init__(self, serial: str) -> None:
        self.serial = serial
        self.name = ""
        self.running = False
        FakeScreenRecorder.instances.append(self)

    def start(
        self,
        name: str,
        bit_rate: int,
        time_limit_s: int,
        size: tuple[int, int] | None = None,
    ) -> None:
        self.name = name
        self.size = size
        self.running = True

    @property
    def is_running(self) -> bool:
        return self.running

    @property
    def elapsed_s(self) -> float:
        return 999.0

    def stop(self) -> tuple[Path, int]:
        self.running = False
        time.sleep(0.02)
        path = config.artifacts_dir() / "screenrecord" / f"{self.name}.mp4"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"fake-mp4")
        return path, path.stat().st_size


@pytest.fixture()
def persisted(monkeypatch):
    calls: list[dict] = []
    monkeypatch.setattr(video_mod, "_persist_video_meta", lambda rid, meta: calls.append(dict(meta)))
    monkeypatch.setattr(video_mod.RecordingVideo, "_probe_screen", lambda self: None)
    monkeypatch.setattr(video_mod.RecordingVideo, "_supports_screenrecord", lambda self: True)
    from app.android import screen as screen_mod

    monkeypatch.setattr(screen_mod, "ScreenRecorder", FakeScreenRecorder, raising=False)
    FakeScreenRecorder.instances.clear()
    return calls


def test_recording_video_segments_and_metadata(persisted) -> None:
    rv = video_mod.RecordingVideo("rec_test", "real-1", enabled=True, segment_seconds=1)
    rv.start()
    time.sleep(0.35)
    rv.stop()
    assert rv.meta["status"] == "completed"
    assert len(rv.meta["segments"]) >= 1
    segment = rv.meta["segments"][0]
    assert segment["index"] == 0
    assert segment["size"] > 0
    assert segment["url"] is None or segment["url"].startswith("/artifacts/")
    assert rv.meta["total_bytes"] >= segment["size"]
    assert persisted


def test_video_target_size_respects_setting(monkeypatch) -> None:
    rv = video_mod.RecordingVideo("rec_size", "real-1", enabled=True)
    original_get = video_mod.config.get
    monkeypatch.setattr(
        video_mod.config,
        "get",
        lambda key, default=None: (
            "1280" if key == "recording.video_size" else original_get(key, default)
        ),
    )
    assert rv._target_size([1200, 2670]) == (574, 1280)
    assert rv._target_size([2670, 1200]) == (1280, 574)
    assert rv._target_size([1200, 960]) is None  # 长边已小于上限
    assert rv._target_size(None) is None

    monkeypatch.setattr(
        video_mod.config,
        "get",
        lambda key, default=None: (
            "original" if key == "recording.video_size" else original_get(key, default)
        ),
    )
    assert rv._target_size([1200, 2670]) is None


def test_video_start_falls_back_to_native_when_size_rejected(monkeypatch) -> None:
    class RejectingRecorder:
        def __init__(self) -> None:
            self.calls: list[tuple[int, int] | None] = []

        def start(self, name, bit_rate, time_limit_s, size=None):
            self.calls.append(size)
            if size is not None:
                raise RuntimeError("size not supported")

    rv = video_mod.RecordingVideo("rec_fallback", "real-1", enabled=True)
    original_get = video_mod.config.get
    monkeypatch.setattr(
        video_mod.config,
        "get",
        lambda key, default=None: (
            "1280" if key == "recording.video_size" else original_get(key, default)
        ),
    )
    recorder = RejectingRecorder()
    assert rv._start_segment(recorder, [1200, 2670]) is None
    assert recorder.calls == [(574, 1280), None]
    assert rv.meta["size_fallback"] is True


def test_recording_video_segment_meta_has_video_screen(monkeypatch, persisted) -> None:
    monkeypatch.setattr(
        video_mod.RecordingVideo, "_probe_screen", lambda self: [1200, 2670]
    )
    original_get = video_mod.config.get
    monkeypatch.setattr(
        video_mod.config,
        "get",
        lambda key, default=None: (
            "1280" if key == "recording.video_size" else original_get(key, default)
        ),
    )
    rv = video_mod.RecordingVideo("rec_vsize", "real-1", enabled=True, segment_seconds=1)
    rv.start()
    time.sleep(0.35)
    rv.stop()
    assert rv.meta["segments"], rv.meta
    segment = rv.meta["segments"][0]
    assert segment["screen"] == [1200, 2670]
    assert segment["video_screen"] == [574, 1280]
    assert FakeScreenRecorder.instances[-1].size == (574, 1280)


def test_recording_video_pause_resume(persisted) -> None:
    rv = video_mod.RecordingVideo("rec_pause", "real-1", enabled=True, segment_seconds=1)
    rv.start()
    time.sleep(0.15)
    rv.pause()
    assert rv.meta["status"] == "paused"
    rv.resume()
    time.sleep(0.15)
    rv.stop()
    assert rv.meta["status"] in ("completed", "partial")
    assert len(rv.meta["segments"]) >= 1


def test_recording_video_disk_guard(monkeypatch, persisted) -> None:
    class Usage:
        free = 1

    monkeypatch.setattr(video_mod.shutil, "disk_usage", lambda path: Usage())
    from app.android import screen as screen_mod

    monkeypatch.setattr(screen_mod, "ScreenRecorder", FakeScreenRecorder, raising=False)
    rv = video_mod.RecordingVideo("rec_disk", "real-1", enabled=True, segment_seconds=1)
    rv.meta["min_free_mb"] = 1
    rv.start()
    time.sleep(0.2)
    rv.stop()
    assert rv.meta["status"] == "disk_full"
    assert rv.meta["segments"] == []


def test_recording_video_fake_driver_skipped(persisted) -> None:
    rv = video_mod.RecordingVideo("rec_fake", "fake-1", enabled=True)
    rv.start()
    assert rv.meta["status"] == "skipped"
    assert rv.meta["segments"] == []


def test_delete_video_files_only_inside_artifacts(tmp_path) -> None:
    inside = config.artifacts_dir() / "screenrecord" / "inside.mp4"
    inside.parent.mkdir(parents=True, exist_ok=True)
    inside.write_bytes(b"x")
    outside = tmp_path / "outside.mp4"
    outside.write_bytes(b"y")
    deleted = video_mod.delete_video_files(
        {"segments": [{"path": str(inside)}, {"path": str(outside)}, {"path": "../../etc/passwd"}]}
    )
    assert deleted == 1
    assert not inside.exists()
    assert outside.exists()
