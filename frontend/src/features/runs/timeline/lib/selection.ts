// 选择规则：统一 [start, end) 半开区间，超出运行范围裁剪并标记 clipped。
import type { TimelineKind, TimelineStep } from '../types'

import { isoToMs, msToIso } from './buckets'

export interface TimeSelection {
  start: string
  end: string
  kind: TimelineKind
  step_id?: string | null
  clipped: boolean
}

export function clipWindow(
  startMs: number,
  endMs: number,
  runStartMs: number,
  runEndMs: number,
): { start: number; end: number; clipped: boolean } | null {
  // 反向窗口视为无效，不自动翻转。
  if (endMs <= startMs) return null
  const lo = startMs
  const hi = endMs
  const clipped = lo < runStartMs || hi > runEndMs
  const start = Math.max(lo, runStartMs)
  const end = Math.min(hi, runEndMs)
  if (end <= start) return null
  return { start, end, clipped }
}

export function makeSelection(
  startMs: number,
  endMs: number,
  runStartMs: number,
  runEndMs: number,
  kind: TimelineKind,
  stepId?: string | null,
): TimeSelection | null {
  const clipped = clipWindow(startMs, endMs, runStartMs, runEndMs)
  if (!clipped) return null
  return {
    start: msToIso(clipped.start),
    end: msToIso(clipped.end),
    kind,
    step_id: stepId ?? null,
    clipped: clipped.clipped,
  }
}

export function selectionFromStep(
  step: Pick<TimelineStep, 'step_id' | 'started_at' | 'ended_at'>,
  runStartMs: number,
  runEndMs: number,
): TimeSelection | null {
  const start = isoToMs(step.started_at)
  const end = isoToMs(step.ended_at)
  if (start === null || end === null) return null
  return makeSelection(start, end, runStartMs, runEndMs, 'step', step.step_id)
}

export function selectionFromContext(
  atMs: number,
  halfSpanMs: number,
  runStartMs: number,
  runEndMs: number,
): TimeSelection | null {
  return makeSelection(atMs - halfSpanMs, atMs + halfSpanMs, runStartMs, runEndMs, 'context')
}

export function selectionFromCustom(
  startMs: number,
  endMs: number,
  runStartMs: number,
  runEndMs: number,
): TimeSelection | null {
  return makeSelection(startMs, endMs, runStartMs, runEndMs, 'custom')
}
