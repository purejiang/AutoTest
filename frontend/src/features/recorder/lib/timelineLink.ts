// 回放时间轴 ↔ 事件流联动的纯逻辑：播放头 → 当前事件、事件 → 相邻跳转、
// 拖动比例 → 内容时间、倍速切换、事件相对录制起点的偏移文案。
// 组件只负责渲染与调用，规则集中在这里，便于单测。

export interface TimelinePointLike {
  event: { seq: number }
  contentMs: number
  percent: number
  segmentIndex: number | null
}

export const PLAYBACK_RATES = [1, 2] as const
export type PlaybackRate = (typeof PLAYBACK_RATES)[number]

/** 播放头所在（或刚经过）的事件：取 contentMs <= 目标值里最靠后的一条。 */
export function activePointAt<T extends TimelinePointLike>(
  points: readonly T[],
  contentMs: number,
  toleranceMs = 0,
): T | null {
  const target = Math.max(0, Number(contentMs) || 0)
  let active: T | null = null
  for (const point of points) {
    if (point.contentMs > target + Math.max(0, toleranceMs)) continue
    if (!active || point.contentMs >= active.contentMs) active = point
  }
  return active
}

/** 播放头附近最近的事件（用于"跳到最近事件"）。 */
export function nearestPoint<T extends TimelinePointLike>(
  points: readonly T[],
  contentMs: number,
): T | null {
  let nearest: T | null = null
  let distance = Number.POSITIVE_INFINITY
  for (const point of points) {
    const next = Math.abs(point.contentMs - contentMs)
    if (next < distance) {
      nearest = point
      distance = next
    }
  }
  return nearest
}

/**
 * 按 seq 顺序的上一条/下一条事件；delta 为 ±1。
 * 事件顺序以 seq 为准（与事件流列表一致），不依赖它们在时间轴上的位置。
 */
export function neighbourPoint<T extends TimelinePointLike>(
  points: readonly T[],
  seq: number | null | undefined,
  delta: number,
): T | null {
  if (points.length === 0 || !Number.isFinite(Number(delta)) || Number(delta) === 0) return null
  const ordered = [...points].sort((a, b) => a.event.seq - b.event.seq)
  if (seq === null || seq === undefined) {
    return delta > 0 ? ordered[0] ?? null : ordered[ordered.length - 1] ?? null
  }
  const index = ordered.findIndex((point) => point.event.seq === seq)
  if (index < 0) return delta > 0 ? ordered[0] ?? null : ordered[ordered.length - 1] ?? null
  const next = index + Math.trunc(delta)
  return ordered[next] ?? null
}

/** 拖动进度条的比例（0..1）→ 内容时间，越界自动夹紧。 */
export function contentMsFromRatio(ratio: number, totalMs: number): number {
  const total = Math.max(0, Number(totalMs) || 0)
  if (total === 0) return 0
  const value = Number.isFinite(Number(ratio)) ? Number(ratio) : 0
  return Math.min(total, Math.max(0, value * total))
}

/** 内容时间 → 进度比例（0..1），用于进度条宽度。 */
export function ratioFromContent(contentMs: number, totalMs: number): number {
  const total = Math.max(0, Number(totalMs) || 0)
  if (total === 0) return 0
  return Math.min(1, Math.max(0, (Number(contentMs) || 0) / total))
}

/** 只允许 1x / 2x；非法值回落到 1x。 */
export function clampPlaybackRate(value: unknown): PlaybackRate {
  return Number(value) === 2 ? 2 : 1
}

/** 在 1x / 2x 之间切换。 */
export function togglePlaybackRate(current: unknown): PlaybackRate {
  return clampPlaybackRate(current) === 2 ? 1 : 2
}

/** 事件相对录制起点的偏移：mm:ss.d（超过 1 小时用 H:mm:ss.d）。 */
export function formatOffsetClock(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(Number(ms))) return '—'
  const total = Math.max(0, Number(ms))
  const tenths = Math.floor((total % 1000) / 100)
  const seconds = Math.floor(total / 1000) % 60
  const minutes = Math.floor(total / 60_000) % 60
  const hours = Math.floor(total / 3_600_000)
  const mm = String(minutes).padStart(2, '0')
  const ss = String(seconds).padStart(2, '0')
  return hours > 0 ? `${hours}:${mm}:${ss}.${tenths}` : `${mm}:${ss}.${tenths}`
}

/** 事件创建时间相对录制开始时间的毫秒偏移；任一无效返回 null。 */
export function eventOffsetMs(createdAt: string | null | undefined, startedAt: string | null | undefined): number | null {
  const event = Date.parse(createdAt ?? '')
  const start = Date.parse(startedAt ?? '')
  if (!Number.isFinite(event) || !Number.isFinite(start)) return null
  return Math.max(0, event - start)
}