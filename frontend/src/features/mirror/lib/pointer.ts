// 镜像 WS `pointer` 控制消息 → 强类型事件；非法/缺字段直接丢弃。
import type { MirrorPointerEvent, MirrorPointerPoint } from '../types'

export function parseCropRect(value: unknown): [number, number, number, number] | undefined {
  if (!Array.isArray(value) || value.length !== 4) return undefined
  const numbers = value.map(Number)
  if (numbers.some((item) => !Number.isFinite(item))) return undefined
  return [numbers[0], numbers[1], numbers[2], numbers[3]]
}

export function parsePointerPoint(value: unknown): MirrorPointerPoint | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as { nx?: unknown; ny?: unknown; dt_ms?: unknown }
  const nx = Number(raw.nx)
  const ny = Number(raw.ny)
  if (!Number.isFinite(nx) || !Number.isFinite(ny)) return null
  return {
    nx: Math.min(1, Math.max(0, nx)),
    ny: Math.min(1, Math.max(0, ny)),
    dtMs:
      typeof raw.dt_ms === 'number' && Number.isFinite(raw.dt_ms)
        ? Math.max(0, raw.dt_ms)
        : undefined,
  }
}

export function parsePointerEvent(msg: {
  action?: unknown
  step_id?: unknown
  nx?: unknown
  ny?: unknown
  from?: unknown
  to?: unknown
  path?: unknown
  duration_ms?: unknown
}): MirrorPointerEvent | null {
  const action = String(msg.action ?? '')
  if (!['tap', 'long_press', 'swipe', 'drag'].includes(action)) return null
  const durationMs =
    typeof msg.duration_ms === 'number' && Number.isFinite(msg.duration_ms)
      ? Math.max(0, msg.duration_ms)
      : undefined
  const stepId = typeof msg.step_id === 'string' ? msg.step_id : undefined
  if (action === 'tap' || action === 'long_press') {
    const point = parsePointerPoint({ nx: msg.nx, ny: msg.ny })
    if (!point) return null
    return {
      source: 'run',
      action: action as 'tap' | 'long_press',
      stepId,
      nx: point.nx,
      ny: point.ny,
      durationMs,
    }
  }
  const from = parsePointerPoint(msg.from)
  const to = parsePointerPoint(msg.to)
  if (!from || !to) return null
  const path = Array.isArray(msg.path)
    ? msg.path.map(parsePointerPoint).filter((point): point is MirrorPointerPoint => point !== null)
    : undefined
  return {
    source: 'run',
    action: action as 'swipe' | 'drag',
    stepId,
    from,
    to,
    path: path && path.length > 0 ? path : undefined,
    durationMs,
  }
}
