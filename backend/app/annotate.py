"""截图标注：在截图里圈出点击位置 / 滑动起终点。

用途（三处共用同一套标记规则与绘制）：

- 录制事件截图（`artifacts/recordings/<id>/shots/*.jpg`）：录制时挂的「操作前画面」，
  事件落库后把点击点画上去，详情页/脚本预览一眼能看到点在哪；
- 运行节点截图（设置 `screenshot_each_step` 后每个节点执行完拍一张）；
- 失败截图（失败现场 + 本次想点但没成功的位置）。

标注是**尽力而为**：Pillow 解码/绘制/编码任何一步失败都返回原图，绝不影响录制或运行。
坐标口径：截图必须是**整屏原始画面**（`driver.screenshot()` / 预览 JPEG 都是），
标记点就是设备当前方向像素坐标，直接按像素落点画，不做缩放换算。
"""

from __future__ import annotations

import io
from pathlib import Path
from typing import Any

from .logs import logger

Point = tuple[int, int]

_MARK_COLOR = (255, 48, 48)  # 点击点：红
_END_COLOR = (64, 196, 255)  # 滑动终点：蓝
_HALO = (255, 255, 255)  # 白色描边，深色/浅色背景都能看清
_MIN_EDGE = 8  # 小于这个尺寸的图（测试用的 1px 占位图）不画


def _to_point(value: Any) -> Point | None:
    """``{"x": 1, "y": 2}`` / 已有 x1/y1 等别名 → (x, y)；非法返回 None。"""
    if not isinstance(value, dict):
        return None
    x, y = value.get("x"), value.get("y")
    if x is None:
        x = value.get("x1")
    if y is None:
        y = value.get("y1")
    try:
        return int(float(x)), int(float(y))
    except (TypeError, ValueError):
        return None


def _target_point(target: Any) -> Point | None:
    """脚本 Target（by=point 才有坐标）；兼容 dict 与 Pydantic 模型（运行时 step.params）。"""
    if target is None:
        return None
    if isinstance(target, dict):
        by, point = target.get("by"), target
    else:
        by, point = getattr(target, "by", None), target
    if str(by or "") != "point":
        return None
    if isinstance(point, dict):
        return _to_point(point)
    try:
        return int(point.x), int(point.y)
    except (AttributeError, TypeError, ValueError):
        return None


def marks_from_event_payload(payload: dict[str, Any] | None) -> dict[str, Any] | None:
    """录制事件 payload → 标注描述；点按给一个点，滑动/拖拽给起点+终点连线。"""
    payload = payload or {}
    start = _to_point(payload.get("from"))
    end = _to_point(payload.get("to"))
    if start is not None and end is not None:
        return {"points": [(start, _MARK_COLOR), (end, _END_COLOR)], "line": (start, end)}
    point = _to_point(payload)
    if point is not None:
        return {"points": [(point, _MARK_COLOR)]}
    return None


def marks_from_step_output(output: dict[str, Any] | None) -> dict[str, Any] | None:
    """运行步骤 output（click/long_click 的 x,y；swipe/drag 的 from/to）→ 标注描述。"""
    output = output or {}
    start = _to_point(output.get("from"))
    end = _to_point(output.get("to"))
    if start is not None and end is not None:
        return {"points": [(start, _MARK_COLOR), (end, _END_COLOR)], "line": (start, end)}
    point = _to_point(output)
    if point is not None:
        return {"points": [(point, _MARK_COLOR)]}
    return None


def marks_from_step_params(params: Any) -> dict[str, Any] | None:
    """脚本节点参数 → 标注描述（失败截图用：目标/起终点是 by=point 时才有坐标）。"""
    if params is None:
        return None
    target = _target_point(getattr(params, "target", None))
    if target is not None:
        return {"points": [(target, _MARK_COLOR)]}
    start = _target_point(getattr(params, "from_", None))
    end = _target_point(getattr(params, "to", None))
    if start is not None and end is not None:
        return {"points": [(start, _MARK_COLOR), (end, _END_COLOR)], "line": (start, end)}
    return None


def _draw(image: Any, marks: dict[str, Any]) -> Any:
    from PIL import ImageDraw

    width, height = image.size
    if width < _MIN_EDGE or height < _MIN_EDGE:
        return image
    draw = ImageDraw.Draw(image)
    radius = max(14, int(min(width, height) * 0.03))

    line = marks.get("line")
    if isinstance(line, tuple) and len(line) == 2:
        (x1, y1), (x2, y2) = line
        draw.line([(x1, y1), (x2, y2)], fill=_HALO, width=max(6, radius // 3))
        draw.line([(x1, y1), (x2, y2)], fill=_MARK_COLOR, width=max(3, radius // 6))

    for point, color in marks.get("points") or []:
        x = min(max(int(point[0]), 0), width - 1)
        y = min(max(int(point[1]), 0), height - 1)
        # 白色外圈 + 彩色圈 + 十字准星 + 圆心点：截图缩略图里也能一眼看到
        draw.ellipse(
            [x - radius - 4, y - radius - 4, x + radius + 4, y + radius + 4],
            outline=_HALO,
            width=6,
        )
        draw.ellipse([x - radius, y - radius, x + radius, y + radius], outline=color, width=4)
        arm = radius + 12
        gap = max(6, radius // 4)
        for from_xy, to_xy in (
            ((x - arm, y), (x - gap, y)),
            ((x + gap, y), (x + arm, y)),
            ((x, y - arm), (x, y - gap)),
            ((x, y + gap), (x, y + arm)),
        ):
            draw.line([from_xy, to_xy], fill=_HALO, width=5)
            draw.line([from_xy, to_xy], fill=color, width=3)
        dot = max(2, radius // 7)
        draw.ellipse([x - dot, y - dot, x + dot, y + dot], fill=color)
    return image


def annotate_raster(data: bytes, marks: dict[str, Any] | None) -> bytes:
    """PNG/JPEG 字节 → 画好标记的字节；任何失败都原样返回。"""
    if not marks or not data:
        return data
    try:
        from PIL import Image

        with Image.open(io.BytesIO(data)) as source:
            fmt = (source.format or "PNG").upper()
            image = source.convert("RGB")
        drawn = _draw(image, marks)
        buffer = io.BytesIO()
        if fmt in ("JPEG", "JPG"):
            drawn.save(buffer, format="JPEG", quality=90)
        else:
            drawn.save(buffer, format="PNG")
        return buffer.getvalue()
    except Exception as exc:  # noqa: BLE001 - 标注失败不能影响截图落盘
        logger.debug("annotate screenshot failed: %s", exc)
        return data


def annotate_file(path: Path, marks: dict[str, Any] | None) -> bool:
    """就地给文件画标记（录制事件截图用）；返回是否写入成功。"""
    if not marks:
        return False
    try:
        data = path.read_bytes()
        annotated = annotate_raster(data, marks)
        if annotated is data or annotated == data:
            return False
        path.write_bytes(annotated)
        return True
    except OSError as exc:  # pragma: no cover - 磁盘异常
        logger.debug("annotate screenshot file failed (%s): %s", path, exc)
        return False
