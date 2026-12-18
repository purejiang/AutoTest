from __future__ import annotations

import json

from autotest_agent import guide_data
from autotest_agent.guide import get_guide
from autotest_agent.shaping import (
    DEFAULT_STEP_LIMIT,
    MAX_OUTPUT_CHARS,
    redact_details,
    shape_run,
    shape_run_detail,
    shape_script_summary,
    truncate_text,
)


def test_shape_run_strips_variables_and_computes_progress() -> None:
    raw = {
        "id": 7,
        "script_id": "s1",
        "script_name": "脚本",
        "device_serial": "fake-1",
        "status": "running",
        "step_index": 2,
        "total_steps": 4,
        "current_step_id": "s2",
        "variables": {"password": "secret"},
        "effective_variables": {"password": "secret"},
        "debug": {"secret": True},
    }
    shaped = shape_run(raw)
    assert "variables" not in shaped
    assert "effective_variables" not in shaped
    assert "debug" not in shaped
    assert shaped["progress"] == {
        "step_index": 2,
        "total_steps": 4,
        "percent": 50,
        "current_step_id": "s2",
    }
    assert "secret" not in json.dumps(shaped)


def test_shape_run_detail_paginates_steps_truncates_output_and_hides_local_path() -> None:
    steps = [
        {
            "id": index,
            "step_id": f"s{index}",
            "step_name": "输出",
            "status": "passed",
            "output": {"stdout": "x" * (MAX_OUTPUT_CHARS + 50)},
        }
        for index in range(3)
    ]
    raw = {
        "id": 1,
        "status": "succeeded",
        "steps": steps,
        "artifacts": [
            {
                "id": 10,
                "kind": "screenshot",
                "name": "shot.png",
                "path": "/local/secret/path/shot.png",
                "url": "/artifacts/run-1/shot.png",
            }
        ],
        "variables": {"token": "secret"},
    }
    detail = shape_run_detail(raw, step_limit=2, step_offset=1)
    assert detail["steps_total"] == 3
    assert detail["steps_limit"] == 2
    assert detail["steps_offset"] == 1
    assert [step["step_id"] for step in detail["steps"]] == ["s1", "s2"]
    assert detail["steps_has_more"] is False
    truncated = detail["steps"][0]
    assert truncated["output_truncated"] is True
    assert truncated["output_original_chars"] == MAX_OUTPUT_CHARS + 50
    assert "[truncated" in truncated["output"]["stdout"]
    assert detail["artifacts"][0]["url"] == "/artifacts/run-1/shot.png"
    assert "path" not in detail["artifacts"][0]
    assert "token" not in json.dumps(detail)
    assert DEFAULT_STEP_LIMIT == 50


def test_redact_details_replaces_values_keeps_keys() -> None:
    raw = {
        "variables": {"a": "1", "b": "2"},
        "effective_variables": {"a": "1"},
        "nested": [{"resolved_variables": {"x": "secret"}}],
        "message": "keep",
    }
    redacted = redact_details(raw)
    assert redacted["variables"] == {"a": "[redacted]", "b": "[redacted]"}
    assert redacted["effective_variables"] == {"a": "[redacted]"}
    assert redacted["nested"][0]["resolved_variables"] == {"x": "[redacted]"}
    assert redacted["message"] == "keep"


def test_truncate_text_marks_original_length() -> None:
    text, truncated, original = truncate_text("abcdef", 3)
    assert truncated is True
    assert original == 6
    assert text.startswith("abc")
    assert "original 6 chars" in text


def test_shape_script_summary_truncates_notes() -> None:
    summary = shape_script_summary({"id": "s1", "name": "n", "notes": "y" * 1000})
    assert len(summary["notes"]) < 600


def test_guide_covers_all_12_node_types_and_can_query_by_type() -> None:
    assert list(guide_data.NODE_TYPES) == [
        "click",
        "long_click",
        "swipe",
        "drag",
        "input",
        "key",
        "wait",
        "app",
        "shell",
        "assert",
        "sub_script",
        "screenshot",
    ]
    guide = get_guide()
    assert guide["schema_version"] == 1
    assert set(guide["nodes"]) == set(guide_data.NODE_TYPES)
    assert "variables" in guide and "settings" in guide and "when" in guide and "targets" in guide
    node = get_guide("click")
    assert node["node_type"] == "click"
    assert "target" in node["node"]["params"]
    assert "untrusted_data_note" in node
