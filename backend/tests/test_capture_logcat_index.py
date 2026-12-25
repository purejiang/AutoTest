"""v0.5.1 logcat 接收时间伴随索引：环形缓冲丢头对齐与失败降级。"""

from __future__ import annotations

import json
import threading
import time
from pathlib import Path

from app.capture.sources import logcat
from app.db import session_scope
from app.models import Artifact, Run


def _insert_run(run_id: int, serial: str = "device-1") -> None:
    with session_scope() as db:
        db.add(Run(id=run_id, script_name="capture", device_serial=serial, status="running"))


class _FakeStream:
    def __init__(self, lines: list[str]) -> None:
        self._it = iter(lines)
        self._gate = threading.Event()

    def __iter__(self):
        return self

    def __next__(self) -> str:
        try:
            return next(self._it)
        except StopIteration:
            self._gate.wait(3)
            raise StopIteration from None

    def open(self) -> None:
        self._gate.set()


class _FakeProcess:
    def __init__(self, lines: list[str]) -> None:
        self.stdout = _FakeStream(lines)

    def terminate(self) -> None:
        self.stdout.open()

    def kill(self) -> None:
        self.terminate()

    def wait(self, timeout: float | None = None) -> int:
        return 0


def _wait_for(predicate, timeout: float = 3.0) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        if predicate():
            return
        time.sleep(0.01)
    raise AssertionError("timeout waiting for logcat capture")


def test_logcat_index_aligns_with_final_file_after_ring_drop(temp_db, monkeypatch) -> None:
    lines = [
        "12-24 03:00:01.000  100  200 I Tag: dropped-1",
        "12-24 03:00:02.000  100  200 I Tag: dropped-2",
        "12-24 03:00:03.000  100  200 I Tag: kept-1",
        "12-24 03:00:04.000  100  200 I Tag: kept-2",
        "    at com.example.Stack.line1",
        "12-24 03:00:05.000  100  200 I Tag: kept-3",
    ]
    _insert_run(55)
    process = _FakeProcess(lines)
    monkeypatch.setattr(logcat, "_spawn_logcat", lambda serial: process)
    capture = logcat.LogcatCapture("device-1", run_id=55, max_lines=4)
    capture.start()
    _wait_for(lambda: capture.lines == 4)
    path = capture.stop()
    assert path is not None
    assert process.stdout._gate.is_set()

    content = path.read_text(encoding="utf-8")
    assert content.splitlines() == lines[2:]
    with session_scope() as db:
        rows = db.query(Artifact).filter(Artifact.kind == "logcat").all()
        assert len(rows) == 1
        meta = rows[0].meta
    assert meta["lines"] == 4
    index_path = Path(meta["index_path"])
    assert index_path == path.with_suffix(".idx.jsonl")
    entries = [json.loads(line) for line in index_path.read_text(encoding="utf-8").splitlines()]
    assert len(entries) == 4
    assert meta["index_lines"] == 4
    assert [e["line"] for e in entries] == [0, 1, 2, 3]
    # 每行 offset 与最终 .log 文件字节偏移一致
    cursor = 0
    for entry, raw_line in zip(entries, lines[2:], strict=True):
        assert entry["offset"] == cursor
        assert content.encode("utf-8")[cursor:].startswith(raw_line.encode("utf-8"))
        assert entry["received_at"].endswith("+00:00")
        cursor += len((raw_line + "\n").encode("utf-8"))
    times = [entry["received_at"] for entry in entries]
    assert times == sorted(times)


def test_logcat_index_write_failure_does_not_block_artifact(temp_db, monkeypatch) -> None:
    _insert_run(56)
    monkeypatch.setattr(logcat, "_spawn_logcat", lambda serial: _FakeProcess(["line-1"]))
    original_write_text = Path.write_text

    def failing_index_write(self: Path, *args, **kwargs):
        if self.suffix == ".jsonl":
            raise OSError("disk full")
        return original_write_text(self, *args, **kwargs)

    monkeypatch.setattr(Path, "write_text", failing_index_write)
    capture = logcat.LogcatCapture("device-1", run_id=56, max_lines=10)
    capture.start()
    _wait_for(lambda: capture.lines == 1)
    path = capture.stop()
    assert path is not None
    assert path.read_text(encoding="utf-8").splitlines() == ["line-1"]
    with session_scope() as db:
        row = db.query(Artifact).filter(Artifact.kind == "logcat").one()
        assert "index_path" not in row.meta
        assert "index_lines" not in row.meta
