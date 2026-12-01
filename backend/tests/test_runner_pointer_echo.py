"""脚本执行前的镜像 pointer 回显：坐标、动作、失败静默。"""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from app import mirror
from app.runner import executors


def fake_ctx(*, serial: str | None = "dev-1", click=None, long_press=None, swipe=None, input_text=None):
    driver = SimpleNamespace(
        serial=serial,
        click=click or (lambda *a, **k: None),
        long_press=long_press or (lambda *a, **k: None),
        swipe=swipe or (lambda *a, **k: None),
        input_text=input_text or (lambda *a, **k: None),
    )
    return SimpleNamespace(
        driver=driver,
        current_step_id="s3",
        ensure_actionable=lambda: None,
        interpolate=lambda value: value,
    )


@pytest.fixture
def pointer_calls(monkeypatch):
    calls: list[tuple[str, str, dict]] = []

    def fake(serial: str, action: str, **kwargs):
        calls.append((serial, action, kwargs))
        return True

    monkeypatch.setattr(mirror, "broadcast_pointer", fake)
    return calls


def resolve_point(monkeypatch, x: int = 10, y: int = 20):
    monkeypatch.setattr(
        executors,
        "_resolve",
        lambda ctx, target: SimpleNamespace(x=x, y=y, bounds=[x, y, x + 1, y + 1]),
    )


def test_click_and_long_click_echo_before_driver(monkeypatch, pointer_calls) -> None:
    resolve_point(monkeypatch, 10, 20)
    order: list[str] = []
    ctx = fake_ctx(
        click=lambda *a, **k: order.append("click"),
        long_press=lambda *a, **k: order.append("long_press"),
    )
    executors.execute_click(ctx, SimpleNamespace(params=SimpleNamespace(target=object())))
    executors.execute_long_click(
        ctx, SimpleNamespace(params=SimpleNamespace(target=object(), duration_ms=800))
    )
    assert [item[1] for item in pointer_calls] == ["tap", "long_press"]
    assert {k: v for k, v in pointer_calls[0][2].items() if v is not None} == {
        "x": 10,
        "y": 20,
        "step_id": "s3",
    }
    assert {k: v for k, v in pointer_calls[1][2].items() if v is not None} == {
        "x": 10,
        "y": 20,
        "duration_ms": 800,
        "step_id": "s3",
    }
    assert order == ["click", "long_press"]


def test_swipe_echoes_path_and_resolved_points(monkeypatch, pointer_calls) -> None:
    monkeypatch.setattr(executors, "_try_scrcpy_path", lambda *a, **k: False)
    points = iter(
        [
            SimpleNamespace(x=1, y=2, bounds=[]),
            SimpleNamespace(x=3, y=4, bounds=[]),
        ]
    )
    monkeypatch.setattr(executors, "_resolve", lambda ctx, target: next(points))
    ctx = fake_ctx()
    executors.execute_swipe(
        ctx,
        SimpleNamespace(
            type="swipe",
            params=SimpleNamespace(from_=object(), to=object(), duration_ms=300, path=None),
        ),
    )
    serial, action, kwargs = pointer_calls[0]
    assert (serial, action) == ("dev-1", "swipe")
    assert kwargs["from_pt"] == (1, 2)
    assert kwargs["to_pt"] == (3, 4)
    assert kwargs["path"] == [(0, 1, 2), (300, 3, 4)]
    assert kwargs["duration_ms"] == 300


def test_input_target_echoes_tap(monkeypatch, pointer_calls) -> None:
    resolve_point(monkeypatch, 5, 6)
    ctx = fake_ctx()
    executors.execute_input(
        ctx,
        SimpleNamespace(
            params=SimpleNamespace(
                text="hello",
                target=object(),
                clear_first=False,
                hide_keyboard=False,
            )
        ),
    )
    assert pointer_calls[0][1] == "tap"
    assert {k: v for k, v in pointer_calls[0][2].items() if v is not None} == {
        "x": 5,
        "y": 6,
        "step_id": "s3",
    }


def test_echo_failure_does_not_break_injection(monkeypatch) -> None:
    resolve_point(monkeypatch)
    monkeypatch.setattr(mirror, "broadcast_pointer", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("boom")))
    clicked: list[tuple[int, int]] = []
    ctx = fake_ctx(click=lambda x, y: clicked.append((x, y)))
    executors.execute_click(ctx, SimpleNamespace(params=SimpleNamespace(target=object())))
    assert clicked == [(10, 20)]


def test_no_serial_does_not_echo(monkeypatch, pointer_calls) -> None:
    resolve_point(monkeypatch)
    ctx = fake_ctx(serial=None)
    executors.execute_click(ctx, SimpleNamespace(params=SimpleNamespace(target=object())))
    assert pointer_calls == []
