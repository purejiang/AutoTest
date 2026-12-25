// 缺口切段：不插值、不跨缺口连线；value=null 的点与 gap 边界都断开。
import { GAP_REASON_LABEL, type TimelineGap, type TimelinePoint } from '../types'

import { isoToMs } from './buckets'

export function gapReasonLabel(reason?: string | null): string {
  if (!reason) return GAP_REASON_LABEL.missing
  return GAP_REASON_LABEL[reason] ?? reason
}

/** 将指标点按缺口切成多个连续段，每段可直接作为一条 ECharts line series。 */
export function splitByGaps(
  points: TimelinePoint[],
  gaps: TimelineGap[],
): TimelinePoint[][] {
  const sorted = [...points].sort((a, b) => (isoToMs(a.ts) ?? 0) - (isoToMs(b.ts) ?? 0))
  // 后端 gap {start: prev.ts, end: point.ts} 表示这两点之间应断开，区间内不再有有效点。
  const ranges = gaps
    .map((gap) => ({ start: isoToMs(gap.start), end: isoToMs(gap.end) }))
    .filter(
      (gap): gap is { start: number; end: number } =>
        gap.start !== null && gap.end !== null && gap.end > gap.start,
    )

  const segments: TimelinePoint[][] = []
  let current: TimelinePoint[] = []
  let prevAt: number | null = null
  for (const point of sorted) {
    const at = isoToMs(point.ts)
    if (point.value === null || at === null) {
      if (current.length > 0) segments.push(current)
      current = []
      prevAt = null
      continue
    }
    if (
      prevAt !== null &&
      ranges.some((gap) => prevAt! <= gap.start && at >= gap.end)
    ) {
      segments.push(current)
      current = []
    }
    current.push(point)
    prevAt = at
  }
  if (current.length > 0) segments.push(current)
  return segments
}
