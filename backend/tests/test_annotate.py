"""截图标注：点击点/滑动起终点画到截图上（录制事件截图、运行节点截图、失败截图共用）。"""

from __future__ import annotations

import io

from PIL import Image

from app.annotate import (
    annotate_raster,
    marks_from_event_payload,
    marks_from_step_output,
    marks_from_step_params,
)


def _jpeg(width: int = 240, height: int = 480, color=(20, 20, 20)) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (width, height), color).save(buffer, format="JPEG", quality=85)
    return buffer.getvalue()


def _png(width: int = 200, height: int = 400, color=(20, 20, 20)) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (width, height), color).save(buffer, format="PNG")
    return buffer.getvalue()


def _pixel(data: bytes, x: int, y: int) -> tuple[int, int, int]:
    with Image.open(io.BytesIO(data)) as image:
        return image.convert("RGB").getpixel((x, y))


def _is_red(pixel: tuple[int, int, int]) -> bool:
    r, g, b = pixel
    return r > 180 and g < 120 and b < 120


def test_tap_marker_is_drawn_at_point() -> None:
    data = _jpeg()
    marks = marks_from_event_payload({"x": 120, "y": 240, "duration_ms": 30})
    assert marks is not None
    drawn = annotate_raster(data, marks)
    assert len(drawn) != len(data)  # 重新编码过
    assert _is_red(_pixel(drawn, 120, 240))
    # 圆心附近一整圈都是标记，远处不受影响
    assert _is_red(_pixel(drawn, 120 + 20, 240))
    assert _pixel(drawn, 10, 10) == (20, 20, 20)


def test_swipe_marker_draws_start_end_and_line() -> None:
    data = _png()
    marks = marks_from_event_payload({"from": {"x": 60, "y": 80}, "to": {"x": 160, "y": 320}})
    assert marks is not None
    drawn = annotate_raster(data, marks)
    assert _is_red(_pixel(drawn, 60, 80))  # 起点红
    end = _pixel(drawn, 160, 320)  # 终点蓝（带白色描边）
    assert end[2] > 180 and end[0] < 120
    # 连线中点附近有标记颜色
    mid = _pixel(drawn, 110, 200)
    assert _is_red(mid) or mid[2] > 180


def test_output_marks_prefer_from_to() -> None:
    marks = marks_from_step_output({"from": {"x": 1, "y": 2}, "to": {"x": 3, "y": 4}})
    assert marks is not None and marks["line"] == ((1, 2), (3, 4))
    assert marks_from_step_output({"x": 5, "y": 6})["points"][0][0] == (5, 6)
    assert marks_from_step_output({"x": 0, "y": 0, "bounds": [0, 0, 0, 0]}) is not None


def test_step_params_marks_only_for_point_targets() -> None:
    from types import SimpleNamespace

    assert marks_from_step_params(SimpleNamespace(target={"by": "text", "value": "x"})) is None
    point = marks_from_step_params(SimpleNamespace(target={"by": "point", "x": 7, "y": 8}))
    assert point is not None and point["points"][0][0] == (7, 8)


def test_invalid_data_returns_original_bytes() -> None:
    junk = b"not an image"
    assert annotate_raster(junk, {"points": [((1, 1), (255, 0, 0))]}) == junk
    # 没有标记时原样返回（不做无谓的重新编码）
    data = _jpeg()
    assert annotate_raster(data, None) == data


def test_tiny_image_is_left_untouched() -> None:
    """测试用的 1x1 占位图：不画、不炸。"""
    buffer = io.BytesIO()
    Image.new("RGB", (1, 1)).save(buffer, format="PNG")
    data = buffer.getvalue()
    assert annotate_raster(data, {"points": [((10, 20), (255, 0, 0))]}) == data
