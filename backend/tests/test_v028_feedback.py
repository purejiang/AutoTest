"""v0.2.8 反馈回归：脚本丢失恢复、stopping 运行清理。"""

from __future__ import annotations

from fastapi import FastAPI
from starlette.testclient import TestClient

from app import config, db, models
from app.api import runs as runs_api
from app.api import scripts as scripts_api
from app.errors import install_error_handlers
from tests.test_runner_kits import insert_run, insert_script, make_script, click_step
from tests.test_runner_kits import runner_env as runner_env


def _app() -> FastAPI:
    app = FastAPI()
    install_error_handlers(app)
    app.include_router(scripts_api.router)
    app.include_router(runs_api.router)
    return app


def test_restore_script_from_run_snapshot(runner_env, tmp_path):
    config.set_file_layer({"runtime.scripts_dir": str(tmp_path / "scripts")})
    data = make_script([click_step("s1")], name="丢失的脚本")
    script_id = insert_script(data, script_id="rec_lost_test")
    run_id = insert_run(data, script_id=script_id, status="stopped")
    path = config.scripts_dir() / f"{script_id}.json"
    path.unlink()

    with TestClient(_app()) as client:
        detail = client.get(f"/api/runs/{run_id}").json()
        assert detail["script_missing"] is True
        restored = client.post("/api/scripts/restore-from-run", json={"run_id": run_id})
        assert restored.status_code == 200, restored.text
        assert restored.json()["id"] == script_id
        assert path.is_file()
        assert client.get(f"/api/runs/{run_id}").json()["script_missing"] is False
        again = client.post("/api/scripts/restore-from-run", json={"run_id": run_id})
        assert again.status_code == 409


def test_delete_stopping_run(runner_env):
    data = make_script([click_step("s1")], name="停止中的运行")
    run_id = insert_run(data, status="stopping")
    with TestClient(_app()) as client:
        response = client.delete(f"/api/runs/{run_id}")
        assert response.status_code == 200, response.text
        assert response.json()["deleted"] is True
        assert client.get(f"/api/runs/{run_id}").status_code == 404
    with db.session_scope() as session:
        assert session.get(models.Run, run_id) is None


def test_bulk_delete_stopping_runs(runner_env):
    data = make_script([click_step("s1")], name="批量停止")
    first = insert_run(data, status="stopping")
    second = insert_run(data, status="stopped")
    with TestClient(_app()) as client:
        response = client.post("/api/runs/bulk-delete", json={"ids": [first, second]})
        assert response.status_code == 200, response.text
        assert response.json()["deleted"] == 2
        assert response.json()["failed"] == []
