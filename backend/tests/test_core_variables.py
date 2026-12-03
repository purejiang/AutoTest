"""根变量文件/API 与变量解析单测（契约 §3/§7.7）。"""

from __future__ import annotations

import json

import pytest
from fastapi import FastAPI
from starlette.testclient import TestClient

from app import config
from app.api import variables as variables_api
from app.errors import install_error_handlers
from app.variables import (
    find_unresolved_references,
    missing_required_variables,
    resolve_variables,
    valid_variable_name,
)


@pytest.fixture()
def variables_client():
    app = FastAPI()
    install_error_handlers(app)
    app.include_router(variables_api.router)
    with TestClient(app) as client:
        yield client


def _variables_path():
    return config.variables_file_path()


def test_get_missing_file_returns_empty(variables_client) -> None:
    response = variables_client.get("/api/variables")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["variables"] == {}
    assert body["path"] == str(_variables_path())
    assert not _variables_path().exists()


def test_put_then_get_roundtrip(variables_client) -> None:
    payload = {
        "variables": {
            "root.account": "alice",
            "root.full": "nice {{root.account}}",
        }
    }
    response = variables_client.put("/api/variables", json=payload)
    assert response.status_code == 200, response.text
    assert response.json()["variables"] == payload["variables"]
    saved = json.loads(_variables_path().read_text(encoding="utf-8"))
    assert saved == payload["variables"]

    fetched = variables_client.get("/api/variables").json()
    assert fetched["variables"] == payload["variables"]


def test_put_rejects_invalid_name(variables_client) -> None:
    response = variables_client.put("/api/variables", json={"variables": {"bad name": "x"}})
    assert response.status_code == 422, response.text
    error = response.json()["error"]
    assert error["code"] == "VALIDATION_ERROR"
    assert error["details"]["errors"][0]["code"] == "invalid_name"
    assert not _variables_path().exists()


def test_put_rejects_cycle(variables_client) -> None:
    response = variables_client.put(
        "/api/variables",
        json={"variables": {"a": "{{b}}", "b": "{{a}}"}},
    )
    assert response.status_code == 422
    details = response.json()["error"]["details"]
    assert any(item["code"] == "cycle" for item in details["errors"])


def test_put_rejects_unknown_reference(variables_client) -> None:
    response = variables_client.put("/api/variables", json={"variables": {"a": "{{nope}}"}})
    assert response.status_code == 422
    details = response.json()["error"]["details"]
    assert details["errors"][0]["code"] == "unknown_reference"
    assert details["errors"][0]["ref"] == "nope"


def test_invalid_file_is_reported_and_not_overwritten(variables_client) -> None:
    path = _variables_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("{not json", encoding="utf-8")
    response = variables_client.get("/api/variables")
    assert response.status_code == 422
    assert response.json()["error"]["details"]["path"] == str(path)
    assert path.read_text(encoding="utf-8") == "{not json"


def test_file_non_object_is_reported(variables_client) -> None:
    path = _variables_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("[]", encoding="utf-8")
    response = variables_client.get("/api/variables")
    assert response.status_code == 422


def test_file_scalars_are_coerced_to_strings(variables_client) -> None:
    path = _variables_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text('{"n": 3, "b": true, "f": 1.5}', encoding="utf-8")
    body = variables_client.get("/api/variables").json()
    assert body["variables"] == {"n": "3", "b": "true", "f": "1.5"}


def test_put_failure_keeps_previous_file(variables_client) -> None:
    variables_client.put("/api/variables", json={"variables": {"a": "1"}})
    response = variables_client.put("/api/variables", json={"variables": {"a": "{{nope}}"}})
    assert response.status_code == 422
    assert json.loads(_variables_path().read_text(encoding="utf-8")) == {"a": "1"}


# ---------------------------------------------------------------- 纯解析


def test_resolve_supports_embedded_references() -> None:
    resolved, cycle, unresolved = resolve_variables({"A": "great"}, {})
    assert resolved == {"A": "great"}
    assert cycle is None
    assert unresolved == []

    resolved, cycle, unresolved = resolve_variables(
        {"B": "nice {{ A }}", "C": "{{B}}!"},
        {"A": "great"},
    )
    assert resolved == {"B": "nice great", "C": "nice great!"}
    assert cycle is None
    assert unresolved == []


def test_resolve_multiple_references_and_literal_text() -> None:
    resolved, _, unresolved = resolve_variables(
        {"path": "/home/{{user}}/{{project}}"},
        {"user": "alice", "project": "demo"},
    )
    assert resolved["path"] == "/home/alice/demo"
    assert unresolved == []


def test_resolve_script_table_shadows_outer_scope() -> None:
    resolved, _, _ = resolve_variables({"A": "{{B}}", "B": "table"}, {"B": "root"})
    assert resolved["A"] == "table"


def test_resolve_recursive_values() -> None:
    resolved, _, _ = resolve_variables(
        {"A": "x {{B}} y", "B": "{{C}}", "C": "z"},
        {},
    )
    assert resolved == {"A": "x z y", "B": "z", "C": "z"}


def test_resolve_cycle_keeps_literal_and_reports() -> None:
    resolved, cycle, _ = resolve_variables({"a": "{{a}}"})
    assert resolved == {"a": "{{a}}"}
    assert cycle == ["a", "a"]


def test_resolve_unknown_keeps_literal_and_reports() -> None:
    resolved, _, unresolved = resolve_variables({"a": "nice {{nope}}"})
    assert resolved == {"a": "nice {{nope}}"}
    assert unresolved == [{"name": "a", "ref": "nope"}]


def test_unresolved_references_respect_outer_scope() -> None:
    assert find_unresolved_references({"a": "{{root.x}}"}, {"root.x": "1"}) == []
    assert find_unresolved_references({"a": "{{root.x}}"}, {}) == [
        {"name": "a", "ref": "root.x"}
    ]


def test_missing_required_variables_uses_trimmed_values() -> None:
    assert missing_required_variables(["a", "b", "c"], {"a": "x", "b": "  ", "c": ""}) == [
        "b",
        "c",
    ]
    assert missing_required_variables(["a"], {"a": "0"}) == []
    assert missing_required_variables(["a"], {}) == ["a"]


def test_valid_variable_name_matches_interpolation_regex() -> None:
    assert valid_variable_name("root.account-1_x")
    assert not valid_variable_name("bad name")
    assert not valid_variable_name("")
