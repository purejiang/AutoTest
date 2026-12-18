"""测试用最小假 AutoTest 后端（ThreadingHTTPServer，内存状态，不依赖真实后端/真机）。"""

from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import parse_qs, unquote, urlparse

TINY_PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32


class FakeBackend:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.requests: list[tuple[str, str]] = []
        self.devices: dict[str, dict[str, Any]] = {
            "fake-1": {
                "serial": "fake-1",
                "state": "device",
                "model": "Fake Phone",
                "brand": "Fake",
                "android_version": "14",
                "sdk": 34,
                "screen_width": 1080,
                "screen_height": 2400,
                "rotation": 0,
                "busy": False,
                "busy_reason": None,
                "mirror": {"active": False, "width": None, "height": None},
            }
        }
        self.mirror: dict[str, dict[str, Any]] = {
            "fake-1": {"active": False, "state": "idle", "width": 1080, "height": 2400, "rotation": 0}
        }
        self.mirror_start_calls = 0
        self.scripts: dict[str, dict[str, Any]] = {}
        self.scripts_seq = 0
        self.runs: dict[int, dict[str, Any]] = {}
        self.runs_seq = 0
        self.default_run_status = "succeeded"
        self.server: ThreadingHTTPServer | None = None
        self.thread: threading.Thread | None = None

    # ------------------------------------------------------------ 生命周期
    def start(self) -> FakeBackend:
        backend = self

        class Handler(BaseHTTPRequestHandler):
            server_version = "FakeAutoTest/1.0"

            def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                return

            def _send_json(self, status: int, payload: Any) -> None:
                body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def _error(self, status: int, code: str, message: str, details: Any = None) -> None:
                self._send_json(status, {"error": {"code": code, "message": message, "details": details or {}}})

            def _read_json(self) -> dict[str, Any]:
                length = int(self.headers.get("Content-Length") or 0)
                if length <= 0:
                    return {}
                raw = self.rfile.read(length)
                try:
                    value = json.loads(raw.decode("utf-8"))
                except ValueError:
                    return {}
                return value if isinstance(value, dict) else {}

            def _handle(self, method: str) -> None:
                parsed = urlparse(self.path)
                path = parsed.path
                query = parse_qs(parsed.query)
                segments = [unquote(part) for part in path.strip("/").split("/") if part]
                with backend.lock:
                    backend.requests.append((method, path))
                if segments[:2] == ["api", "health"] and method == "GET":
                    self._send_json(
                        200,
                        {
                            "status": "ok",
                            "version": "0.4.2-fake",
                            "db": "ok",
                            "adb": {"path": "adb", "version": "1.0", "devices": len(backend.devices)},
                        },
                    )
                    return
                if segments == ["api", "devices"] and method == "GET":
                    with backend.lock:
                        items = [dict(item) for item in backend.devices.values()]
                    self._send_json(200, {"items": items, "total": len(items)})
                    return
                if len(segments) >= 4 and segments[:2] == ["api", "devices"]:
                    serial = segments[2]
                    tail = segments[3:]
                    if self._handle_device(method, serial, tail, query):
                        return
                if segments == ["api", "scripts"] and method == "GET":
                    with backend.lock:
                        items = list(backend.scripts.values())
                    q = (query.get("query") or [""])[0]
                    if q:
                        items = [item for item in items if q in str(item.get("name") or "")]
                    total = len(items)
                    limit = int((query.get("limit") or ["20"])[0])
                    offset = int((query.get("offset") or ["0"])[0])
                    page = items[offset : offset + limit]
                    self._send_json(200, {"items": page, "total": total})
                    return
                if segments == ["api", "scripts"] and method == "POST":
                    body = self._read_json()
                    name = str(body.get("name") or "").strip()
                    if not name:
                        self._error(422, "VALIDATION_ERROR", "name required", {"errors": []})
                        return
                    with backend.lock:
                        backend.scripts_seq += 1
                        script_id = f"s{backend.scripts_seq:04d}"
                        record = {
                            "id": script_id,
                            "name": name,
                            "notes": str(body.get("notes") or ""),
                            "source": "manual",
                            "origin_recording_id": None,
                            "schema_version": 1,
                            "project_id": body.get("project_id"),
                            "enabled": True,
                            "disabled_reason": "",
                            "created_at": "2026-12-18T00:00:00.000+00:00",
                            "updated_at": f"2026-12-18T00:00:{backend.scripts_seq:02d}.000+00:00",
                            "data": body.get("data") or {"schema_version": 1, "name": name, "steps": []},
                            "step_count": len((body.get("data") or {}).get("steps") or [])
                            if isinstance(body.get("data"), dict)
                            else 0,
                            "last_run": None,
                        }
                        backend.scripts[script_id] = record
                    self._send_json(200, record)
                    return
                if segments == ["api", "scripts", "validate"] and method == "POST":
                    body = self._read_json()
                    data = body.get("data")
                    errors: list[dict[str, Any]] = []
                    warnings: list[dict[str, Any]] = []
                    if not isinstance(data, dict) or not isinstance(data.get("steps"), list) or not data["steps"]:
                        errors.append({"path": "script.steps", "code": "too_short", "message": "steps required"})
                    else:
                        seen: set[str] = set()
                        for index, step in enumerate(data["steps"]):
                            if not isinstance(step, dict):
                                continue
                            step_id = str(step.get("id") or "")
                            if step_id in seen:
                                errors.append(
                                    {
                                        "path": f"steps[{index}].id",
                                        "code": "duplicate_step_id",
                                        "message": f"duplicate step id: {step_id}",
                                    }
                                )
                            seen.add(step_id)
                    self._send_json(200, {"valid": not errors, "errors": errors, "warnings": warnings})
                    return
                if len(segments) == 3 and segments[:2] == ["api", "scripts"] and method == "GET":
                    script_id = segments[2]
                    with backend.lock:
                        record = backend.scripts.get(script_id)
                    if record is None:
                        self._error(404, "NOT_FOUND", "script not found", {"id": script_id})
                        return
                    self._send_json(200, record)
                    return
                if len(segments) == 3 and segments[:2] == ["api", "scripts"] and method == "PUT":
                    script_id = segments[2]
                    body = self._read_json()
                    with backend.lock:
                        record = backend.scripts.get(script_id)
                        if record is None:
                            self._error(404, "NOT_FOUND", "script not found", {"id": script_id})
                            return
                        expected = body.get("expected_updated_at")
                        if expected is not None and expected != record["updated_at"]:
                            self._error(
                                409,
                                "CONFLICT",
                                "script has been modified",
                                {
                                    "reason": "updated_at_mismatch",
                                    "script_id": script_id,
                                    "expected_updated_at": expected,
                                    "current_updated_at": record["updated_at"],
                                },
                            )
                            return
                        if body.get("data") is not None:
                            record["data"] = body["data"]
                            record["step_count"] = len(body["data"].get("steps") or [])
                        if body.get("name") is not None:
                            record["name"] = body["name"]
                        if body.get("notes") is not None:
                            record["notes"] = body["notes"]
                        if any(key in body for key in ("data", "name", "notes")):
                            backend.scripts_seq += 1
                            record["updated_at"] = f"2026-12-18T00:01:{backend.scripts_seq:02d}.000+00:00"
                    self._send_json(200, record)
                    return
                if segments == ["api", "runs"] and method == "POST":
                    self._handle_run_start(self._read_json())
                    return
                if segments == ["api", "runs"] and method == "GET":
                    with backend.lock:
                        items = [backend._run_summary(run) for run in backend.runs.values()]
                    status_filter = (query.get("status") or [""])[0]
                    script_filter = (query.get("script_id") or [""])[0]
                    if status_filter:
                        items = [item for item in items if item["status"] == status_filter]
                    if script_filter:
                        items = [item for item in items if item["script_id"] == script_filter]
                    total = len(items)
                    limit = int((query.get("limit") or ["20"])[0])
                    offset = int((query.get("offset") or ["0"])[0])
                    page = items[offset : offset + limit]
                    self._send_json(200, {"items": page, "total": total})
                    return
                if len(segments) >= 3 and segments[:2] == ["api", "runs"]:
                    try:
                        run_id = int(segments[2])
                    except ValueError:
                        self._error(404, "NOT_FOUND", "run not found", {})
                        return
                    if len(segments) == 3 and method == "GET":
                        with backend.lock:
                            run = backend.runs.get(run_id)
                        if run is None:
                            self._error(404, "NOT_FOUND", "run not found", {"run_id": run_id})
                            return
                        self._send_json(200, run)
                        return
                    if segments[3:] == ["stop"] and method == "POST":
                        with backend.lock:
                            run = backend.runs.get(run_id)
                            if run is None:
                                self._error(404, "NOT_FOUND", "run not found", {"run_id": run_id})
                                return
                            if run["status"] not in {"queued", "running", "paused", "stopping"}:
                                self._error(409, "CONFLICT", "run is not active", {"run_id": run_id})
                                return
                            run["status"] = "stopped"
                            run["ended_at"] = "2026-12-18T00:02:00.000+00:00"
                        self._send_json(200, {"run_id": run_id, "status": "stopped"})
                        return
                self._error(404, "NOT_FOUND", f"unknown route: {method} {path}", {})

            def _handle_device(self, method: str, serial: str, tail: list[str], query: dict[str, Any]) -> bool:
                if serial not in backend.devices:
                    self._error(503, "DEVICE_UNAVAILABLE", f"device {serial} unavailable", {"serial": serial})
                    return True
                device = backend.devices[serial]
                if tail == ["info"] and method == "GET":
                    payload = {
                        **device,
                        "serial": serial,
                        "current_app": {"package": "com.example.game", "activity": ".MainActivity"},
                    }
                    self._send_json(200, payload)
                    return True
                if tail == ["screenshot"] and method == "GET":
                    self.send_response(200)
                    self.send_header("Content-Type", "image/png")
                    self.send_header("Content-Length", str(len(TINY_PNG)))
                    self.end_headers()
                    self.wfile.write(TINY_PNG)
                    return True
                if tail == ["hierarchy"] and method == "GET":
                    tree = {
                        "class_name": "android.widget.FrameLayout",
                        "text": "",
                        "resource_id": "",
                        "content_desc": "",
                        "package": "com.example.game",
                        "bounds": [0, 0, 1080, 2400],
                        "clickable": False,
                        "enabled": True,
                        "visible": True,
                        "children": [
                            {
                                "class_name": "android.widget.TextView",
                                "text": "开始游戏",
                                "resource_id": "btn_start",
                                "content_desc": "",
                                "package": "com.example.game",
                                "bounds": [100, 1000, 980, 1150],
                                "clickable": True,
                                "enabled": True,
                                "visible": True,
                                "children": [],
                            },
                            {
                                "class_name": "android.widget.TextView",
                                "text": "x" * 500,
                                "resource_id": "",
                                "content_desc": "说明",
                                "package": "com.example.game",
                                "bounds": [100, 1200, 980, 1300],
                                "clickable": False,
                                "enabled": True,
                                "visible": True,
                                "children": [],
                            },
                        ],
                    }
                    self._send_json(200, {"node": tree, "node_count": 3, "elapsed_ms": 12})
                    return True
                if tail == ["mirror", "status"] and method == "GET":
                    with backend.lock:
                        status = {**backend.mirror[serial], "serial": serial}
                    self._send_json(200, status)
                    return True
                if tail == ["mirror", "start"] and method == "POST":
                    with backend.lock:
                        backend.mirror_start_calls += 1
                        backend.mirror[serial] = {
                            "active": True,
                            "state": "streaming",
                            "width": 1080,
                            "height": 2400,
                            "rotation": 0,
                        }
                        device["mirror"] = {"active": True, "width": 1080, "height": 2400}
                    self._send_json(
                        200,
                        {
                            "active": True,
                            "serial": serial,
                            "session_id": "fake-session",
                            **backend.mirror[serial],
                        },
                    )
                    return True
                if tail == ["mirror", "stop"] and method == "POST":
                    with backend.lock:
                        backend.mirror[serial] = {
                            "active": False,
                            "state": "idle",
                            "width": 1080,
                            "height": 2400,
                            "rotation": 0,
                        }
                        device["mirror"] = {"active": False, "width": None, "height": None}
                    self._send_json(200, {"active": False, "serial": serial})
                    return True
                return False

            def _handle_run_start(self, body: dict[str, Any]) -> None:
                script_id = str(body.get("script_id") or "")
                serial = str(body.get("serial") or "")
                if not script_id or script_id not in backend.scripts:
                    self._error(404, "NOT_FOUND", "script not found", {"id": script_id})
                    return
                if not serial or serial not in backend.devices:
                    self._error(503, "DEVICE_UNAVAILABLE", f"device {serial} unavailable", {"serial": serial})
                    return
                variables = body.get("variables") or {}
                with backend.lock:
                    backend.runs_seq += 1
                    run_id = backend.runs_seq
                    run = {
                        "id": run_id,
                        "script_id": script_id,
                        "script_name": backend.scripts[script_id]["name"],
                        "device_serial": serial,
                        "status": backend.default_run_status,
                        "started_at": "2026-12-18T00:00:00.000+00:00",
                        "ended_at": "2026-12-18T00:00:01.000+00:00"
                        if backend.default_run_status not in {"queued", "running", "paused", "stopping"}
                        else None,
                        "created_at": "2026-12-18T00:00:00.000+00:00",
                        "current_step_id": "s1",
                        "step_index": 1,
                        "total_steps": 1,
                        "error": None,
                        "summary": {"passed_steps": 1, "failed_steps": 0},
                        "debug": {},
                        # 故意包含解析后的变量值：agent 层必须不回显。
                        "variables": {**variables, "secret": "TOP-SECRET"},
                        "effective_variables": {"account": "TOP-SECRET"},
                        "steps": [
                            {
                                "id": 1,
                                "run_id": run_id,
                                "step_id": "s1",
                                "step_name": "点击",
                                "step_type": "click",
                                "step_index": 0,
                                "status": "passed",
                                "attempts": 1,
                                "started_at": "2026-12-18T00:00:00.000+00:00",
                                "ended_at": "2026-12-18T00:00:01.000+00:00",
                                "duration_ms": 1000,
                                "error": None,
                                "output": {"stdout": "ok"},
                            }
                        ],
                        "artifacts": [
                            {
                                "id": 1,
                                "run_id": run_id,
                                "step_result_id": 1,
                                "kind": "screenshot",
                                "name": "s1-fail.png",
                                "path": "/secret/local/path/s1-fail.png",
                                "url": "/artifacts/run-1/s1-fail.png",
                                "size": 123,
                                "created_at": "2026-12-18T00:00:01.000+00:00",
                            }
                        ],
                        "script_missing": False,
                    }
                    backend.runs[run_id] = run
                self._send_json(200, run)

            def do_GET(self) -> None:  # noqa: N802
                self._handle("GET")

            def do_POST(self) -> None:  # noqa: N802
                self._handle("POST")

            def do_PUT(self) -> None:  # noqa: N802
                self._handle("PUT")

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        return self

    @property
    def url(self) -> str:
        assert self.server is not None
        host, port = self.server.server_address[:2]
        return f"http://{host}:{port}"

    def close(self) -> None:
        if self.server is not None:
            self.server.shutdown()
            self.server.server_close()
            self.server = None
        if self.thread is not None:
            self.thread.join(timeout=2)
            self.thread = None

    def _run_summary(self, run: dict[str, Any]) -> dict[str, Any]:
        return {
            "id": run["id"],
            "script_id": run["script_id"],
            "script_name": run["script_name"],
            "device_serial": run["device_serial"],
            "status": run["status"],
            "started_at": run["started_at"],
            "ended_at": run["ended_at"],
            "created_at": run["created_at"],
            "current_step_id": run["current_step_id"],
            "step_index": run["step_index"],
            "total_steps": run["total_steps"],
            "error": run["error"],
            "summary": run["summary"],
            "variables": run["variables"],
            "effective_variables": run["effective_variables"],
        }

    def add_running_run(self, script_id: str = "s0001", serial: str = "fake-1") -> int:
        with self.lock:
            self.runs_seq += 1
            run_id = self.runs_seq
            self.runs[run_id] = {
                "id": run_id,
                "script_id": script_id,
                "script_name": self.scripts.get(script_id, {}).get("name", "run"),
                "device_serial": serial,
                "status": "running",
                "started_at": "2026-12-18T00:00:00.000+00:00",
                "ended_at": None,
                "created_at": "2026-12-18T00:00:00.000+00:00",
                "current_step_id": "s1",
                "step_index": 0,
                "total_steps": 2,
                "error": None,
                "summary": None,
                "debug": {},
                "variables": {"secret": "TOP-SECRET"},
                "effective_variables": {"secret": "TOP-SECRET"},
                "steps": [],
                "artifacts": [],
                "script_missing": False,
            }
            return run_id
