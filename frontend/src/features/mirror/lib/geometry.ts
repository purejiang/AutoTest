// 镜像几何：hello/config 的 display/crop → 设备当前方向坐标与画布坐标互换。
// 坐标约定：
// - 设备坐标：当前显示方向像素（层级 bounds、注入坐标）；
// - 画布坐标：镜像 canvas 的 CSS 像素（已裁到 crop 区域）；
// - 归一化坐标：相对 crop 区域 0..1（镜像 WS touch/pointer 使用）。
import type { MirrorHelloInfo } from '../types'

export type CropRect = [number, number, number, number]

export interface MirrorGeometry {
  displayWidth: number
  displayHeight: number
  /** 当前显示方向的 crop 矩形 (x, y, w, h)；无 crop 时是整屏。 */
  cropRect: CropRect
}

function positive(value: unknown): number {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : 0
}

/** 从 hello/config 构造；老后端没有 display/crop 时退回编码尺寸 + 整屏。 */
export function geometryFromHello(hello: MirrorHelloInfo | null | undefined): MirrorGeometry | null {
  if (!hello) return null
  const displayWidth = positive(hello.displayWidth) || positive(hello.width)
  const displayHeight = positive(hello.displayHeight) || positive(hello.height)
  if (displayWidth <= 0 || displayHeight <= 0) return null
  const raw = hello.cropRect
  const cropRect: CropRect =
    raw && raw.length === 4 && raw.every((item) => Number.isFinite(Number(item)))
      ? [Number(raw[0]), Number(raw[1]), positive(raw[2]), positive(raw[3])]
      : [0, 0, displayWidth, displayHeight]
  if (cropRect[2] <= 0 || cropRect[3] <= 0) {
    return { displayWidth, displayHeight, cropRect: [0, 0, displayWidth, displayHeight] }
  }
  return { displayWidth, displayHeight, cropRect }
}

export function deviceToNormalized(
  x: number,
  y: number,
  geometry: MirrorGeometry,
): { nx: number; ny: number } {
  const [, , width, height] = geometry.cropRect
  if (width <= 0 || height <= 0) return { nx: 0, ny: 0 }
  const [cx, cy] = geometry.cropRect
  return {
    nx: clamp((x - cx) / width),
    ny: clamp((y - cy) / height),
  }
}

export function normalizedToDevice(
  nx: number,
  ny: number,
  geometry: MirrorGeometry,
): { x: number; y: number } {
  const [cx, cy, width, height] = geometry.cropRect
  return {
    x: Math.round(cx + clamp(nx) * width),
    y: Math.round(cy + clamp(ny) * height),
  }
}

/** SVG viewBox：直接把设备坐标映射到覆盖层（canvas 已只显示 crop 区域）。 */
export function cropViewBox(geometry: MirrorGeometry): string {
  const [x, y, width, height] = geometry.cropRect
  return `${x} ${y} ${width} ${height}`
}

export interface DeviceBox {
  x: number
  y: number
  width: number
  height: number
}

export function boundsToBox(bounds: readonly number[]): DeviceBox | null {
  const [x1, y1, x2, y2] = bounds ?? []
  const left = Number(x1)
  const top = Number(y1)
  const right = Number(x2)
  const bottom = Number(y2)
  if (![left, top, right, bottom].every((item) => Number.isFinite(item))) return null
  return {
    x: Math.min(left, right),
    y: Math.min(top, bottom),
    width: Math.abs(right - left),
    height: Math.abs(bottom - top),
  }
}

/**
 * 截图尺寸与设备显示尺寸不一致时（部分 ROM 会缩放 screencap），
 * 把设备框按比例映射到截图 CSS 坐标。
 */
export function boxToImage(box: DeviceBox, geometry: MirrorGeometry, imageWidth: number, imageHeight: number): DeviceBox {
  const sx = geometry.displayWidth > 0 ? imageWidth / geometry.displayWidth : 1
  const sy = geometry.displayHeight > 0 ? imageHeight / geometry.displayHeight : 1
  return { x: box.x * sx, y: box.y * sy, width: box.width * sx, height: box.height * sy }
}

function clamp(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}
