"""逐事件截图：操作前最近帧挂载、落盘、payload、删除清理。"""

from __future__ import annotations

from app import config, db, models
from app.android.driver import FakeDriver
from app.recorder.session import WebRecorderSession
from app.recorder.video import delete_recording_shots


def _make_recording(recording_id: str, status: str = "recording") -> None:
    with db.session_scope() as session:
        session.add(
            models.Recording(
                id=recording_id,
                name="shot",
                serial="fake-shot",
                status=status,
                meta={},
            )
        )


def test_preview_frame_is_attached_before_event(temp_db):
    _make_recording("rec_shot")
    worker = WebRecorderSession("rec_shot", "fake-shot", lambda serial: FakeDriver(serial))
    try:
        # 生产由后台线程采样；测试直接采一帧，避免时序抖动。
        worker._capture_preview_frame()
        written = worker._record_event("tap", {"x": 10, "y": 20})
        assert written is not None
    finally:
        worker._stop_preview_sampler()
    with db.session_scope() as session:
        event = session.get(models.RecordingEvent, ("rec_shot", 1))
        assert event is not None
        screenshot = event.payload["screenshot"]
        assert screenshot.startswith("/artifacts/recordings/rec_shot/shots/")
        assert screenshot.endswith(".jpg")
        assert event.payload.get("screenshot_at")
    path = config.artifacts_dir() / "recordings/rec_shot/shots/0001.jpg"
    assert path.is_file()
    assert path.read_bytes().startswith(b"\xff\xd8")
    assert delete_recording_shots("rec_shot", [1]) == 1
    assert not path.exists()
    assert delete_recording_shots("rec_shot") == 1


def test_no_preview_frame_means_no_screenshot(temp_db):
    _make_recording("rec_shot_none")
    worker = WebRecorderSession("rec_shot_none", "fake-shot", lambda serial: FakeDriver(serial))
    try:
        written = worker._record_event("tap", {"x": 1, "y": 2})
        assert written is not None
    finally:
        worker._stop_preview_sampler()
    with db.session_scope() as session:
        event = session.get(models.RecordingEvent, ("rec_shot_none", 1))
        assert event is not None
        assert "screenshot" not in (event.payload or {})


def test_stale_preview_frame_is_not_attached(temp_db):
    _make_recording("rec_shot_stale")
    worker = WebRecorderSession("rec_shot_stale", "fake-shot", lambda serial: FakeDriver(serial))
    try:
        worker._capture_preview_frame()
        with worker._preview_lock:
            assert worker._preview_frame is not None
            path, captured_at, captured_iso, suffix = worker._preview_frame
            worker._preview_frame = (path, captured_at - 20.0, captured_iso, suffix)
        written = worker._record_event("tap", {"x": 1, "y": 2})
        assert written is not None
    finally:
        worker._stop_preview_sampler()
    with db.session_scope() as session:
        event = session.get(models.RecordingEvent, ("rec_shot_stale", 1))
        assert event is not None
        assert "screenshot" not in (event.payload or {})


def test_png_fallback_when_driver_lacks_jpeg(temp_db):
    class PngOnlyDriver(FakeDriver):
        screenshot_jpeg = None  # type: ignore[assignment]

    _make_recording("rec_shot_png")
    worker = WebRecorderSession("rec_shot_png", "fake-shot", lambda serial: PngOnlyDriver(serial))
    try:
        worker._capture_preview_frame()
        written = worker._record_event("tap", {"x": 1, "y": 2})
        assert written is not None
    finally:
        worker._stop_preview_sampler()
    with db.session_scope() as session:
        event = session.get(models.RecordingEvent, ("rec_shot_png", 1))
        assert event is not None
        assert event.payload["screenshot"].endswith(".png")
    assert (config.artifacts_dir() / "recordings/rec_shot_png/shots/0001.png").is_file()


def test_preview_temp_is_cleaned_on_stop(temp_db):
    _make_recording("rec_shot_clean")
    worker = WebRecorderSession("rec_shot_clean", "fake-shot", lambda serial: FakeDriver(serial))
    worker._capture_preview_frame()
    shots = config.artifacts_dir() / "recordings/rec_shot_clean/shots"
    assert (shots / ".preview.jpg").is_file()
    worker._stop_preview_sampler()
    assert not (shots / ".preview.jpg").exists()
    assert worker._preview_frame is None


def test_attached_shot_is_annotated_with_click_point(temp_db):
    """录制事件截图要圈出点击位置：详情页/脚本预览一眼能看出点在哪。"""
    import io

    from PIL import Image

    from app.android.driver import FakeDriver

    class ShotDriver(FakeDriver):
        def screenshot_jpeg(self, quality: int = 80) -> bytes:
            buffer = io.BytesIO()
            Image.new("RGB", (240, 480), (18, 18, 18)).save(buffer, format="JPEG", quality=85)
            return buffer.getvalue()

    _make_recording("rec_shot_annot")
    worker = WebRecorderSession("rec_shot_annot", "fake-shot", lambda serial: ShotDriver(serial))
    try:
        worker._capture_preview_frame()
        assert worker._record_event("tap", {"x": 120, "y": 240, "duration_ms": 40}) is not None
    finally:
        worker._stop_preview_sampler()

    path = config.artifacts_dir() / "recordings/rec_shot_annot/shots/0001.jpg"
    assert path.is_file()
    with Image.open(path) as image:
        rgb = image.convert("RGB")
        # 点击点附近被画上红色标记，远处保持原底色
        r, g, b = rgb.getpixel((120, 240))
        assert r > 180 and g < 120 and b < 120, (r, g, b)
        assert rgb.getpixel((10, 10)) == (18, 18, 18)


def test_swipe_shot_is_annotated_with_start_and_end(temp_db):
    import io

    from PIL import Image

    from app.android.driver import FakeDriver

    class ShotDriver(FakeDriver):
        def screenshot_jpeg(self, quality: int = 80) -> bytes:
            buffer = io.BytesIO()
            Image.new("RGB", (240, 480), (18, 18, 18)).save(buffer, format="JPEG", quality=85)
            return buffer.getvalue()

    _make_recording("rec_shot_swipe")
    worker = WebRecorderSession("rec_shot_swipe", "fake-shot", lambda serial: ShotDriver(serial))
    try:
        worker._capture_preview_frame()
        assert (
            worker._record_event(
                "swipe",
                {"from": {"x": 60, "y": 80}, "to": {"x": 200, "y": 400}, "duration_ms": 300},
            )
            is not None
        )
    finally:
        worker._stop_preview_sampler()

    path = config.artifacts_dir() / "recordings/rec_shot_swipe/shots/0001.jpg"
    with Image.open(path) as image:
        rgb = image.convert("RGB")
        r, g, b = rgb.getpixel((60, 80))  # 起点红
        assert r > 180 and g < 120 and b < 120
        r2, g2, b2 = rgb.getpixel((200, 400))  # 终点蓝
        assert b2 > 180 and r2 < 120


def test_attached_shot_records_age_metadata(temp_db):
    """截图是操作前采样帧：payload 记 screenshot_age_ms，前端据此显示「早 N.Ns」。"""
    _make_recording("rec_shot_age")
    worker = WebRecorderSession("rec_shot_age", "fake-shot", lambda serial: FakeDriver(serial))
    try:
        worker._capture_preview_frame()
        assert worker._record_event("tap", {"x": 10, "y": 20}) is not None
    finally:
        worker._stop_preview_sampler()
    with db.session_scope() as session:
        event = session.get(models.RecordingEvent, ("rec_shot_age", 1))
        age = event.payload.get("screenshot_age_ms")
        assert isinstance(age, int) and age >= 0
        assert event.payload.get("screenshot_at")

