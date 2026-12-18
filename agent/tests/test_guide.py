from __future__ import annotations

import ast
from pathlib import Path

from autotest_agent import guide_data


def test_guide_node_types_match_backend_schemas() -> None:
    """漂移护栏：节点类型集合必须与后端 schemas.py 的 NODE_TYPES / STEP_MODELS 一致。"""
    schemas_path = Path(__file__).resolve().parents[2] / "backend" / "app" / "schemas.py"
    if not schemas_path.is_file():
        return
    tree = ast.parse(schemas_path.read_text(encoding="utf-8"))
    node_types: list[str] | None = None
    step_model_keys: list[str] | None = None
    for node in tree.body:
        if isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name) and node.target.id == "NODE_TYPES":
            if isinstance(node.value, ast.Tuple):
                node_types = [elt.value for elt in node.value.elts if isinstance(elt, ast.Constant)]
        if isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name) and node.target.id == "STEP_MODELS":
            if isinstance(node.value, ast.Dict):
                step_model_keys = [key.value for key in node.value.keys if isinstance(key, ast.Constant)]
    assert node_types == list(guide_data.NODE_TYPES)
    assert step_model_keys == list(guide_data.NODE_TYPES)


def test_guide_covers_boundary_and_matches_backend_models() -> None:
    from autotest_agent.guide import get_guide

    guide = get_guide()
    boundary = guide["boundary"]
    assert boundary["shape"]["mode"]  # type: ignore[index]
    assert boundary["rule"]["dismiss"]  # type: ignore[index]
    assert boundary["example"]["rules"][0]["id"] == "allow-notification"  # type: ignore[index]
    assert get_guide("click")["boundary"] == boundary  # type: ignore[index]

    schemas_path = Path(__file__).resolve().parents[2] / "backend" / "app" / "schemas.py"
    if not schemas_path.is_file():
        return
    tree = ast.parse(schemas_path.read_text(encoding="utf-8"))
    classes = {node.name for node in tree.body if isinstance(node, ast.ClassDef)}
    for expected in (
        "BoundarySettings",
        "BoundaryRule",
        "BoundaryClickTarget",
        "BoundaryClickDismiss",
        "BoundaryKeyDismiss",
    ):
        assert expected in classes
    assert "boundary" in guide["settings"]  # type: ignore[operator]
