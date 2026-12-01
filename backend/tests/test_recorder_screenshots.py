"""逐事件截图：落盘、payload 更新、删除清理。"""

from __future__ import annotations

from app import config, db, models
from app.android.driver import FakeDriver
from app.recorder.session import WebRecorderSession
from app.recorder.video import delete_recording_shots


def test_capture_event_screenshot(temp_db):
    with db.session_scope() as session:
        session.add(
            models.Recording(
                id="rec_shot",
                name="shot",
                serial="fake-shot",
                status="stopped",
                meta={},
            )
        )
        session.add(
            models.RecordingEvent(
                recording_id="rec_shot",
                seq=1,
                kind="tap",
                payload={"x": 10, "y": 20},
                confidence="high",
            )
        )
    worker = WebRecorderSession("rec_shot", "fake-shot", lambda serial: FakeDriver(serial))
    try:
        worker._capture_screenshot(1)
    finally:
        worker._stop_hierarchy_sampler()
    with db.session_scope() as session:
        event = session.get(models.RecordingEvent, ("rec_shot", 1))
        assert event is not None
        screenshot = event.payload["screenshot"]
        assert screenshot.startswith("/artifacts/recordings/rec_shot/shots/")
    path = config.artifacts_dir() / "recordings/rec_shot/shots/0001.png"
    assert path.is_file()
    assert delete_recording_shots("rec_shot", [1]) == 1
    assert not path.exists()
    assert delete_recording_shots("rec_shot") == 1
