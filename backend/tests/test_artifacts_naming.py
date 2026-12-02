"""产物命名/状态常量的公共模块测试。"""

from __future__ import annotations

from app.artifacts import safe_artifact_name, safe_serial
from app.run_status import (
    ACTIVE_RUN_STATUSES,
    RUN_STATUS_LABELS,
    TERMINAL_RUN_STATUSES,
    is_terminal_run_status,
)


def test_safe_artifact_name_keeps_cjk_and_blocks_paths() -> None:
    assert safe_artifact_name("2-12_s6_区服信息") == "2-12_s6_区服信息"
    assert safe_artifact_name("../a/b 截图") == "a_b_截图"
    assert safe_artifact_name("", "screenshot") == "screenshot"


def test_safe_serial_keeps_adb_tls_chars() -> None:
    assert safe_serial("adb-172bf045-42Jl4J._adb-tls-connect._tcp") == (
        "adb-172bf045-42Jl4J._adb-tls-connect._tcp"
    )
    assert safe_serial("../bad serial") == "bad_serial"
    assert safe_serial(None, "default") == "default"


def test_run_status_sets_are_consistent() -> None:
    assert "partial" in TERMINAL_RUN_STATUSES
    assert "partial" not in ACTIVE_RUN_STATUSES
    assert RUN_STATUS_LABELS["partial"] == "部分通过"
    assert is_terminal_run_status("partial") is True
    assert is_terminal_run_status("running") is False
