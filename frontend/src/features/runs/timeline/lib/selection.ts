// 选择规则：统一 [start, end) 半开区间，超出运行范围裁剪并标记 clipped。
import type { TimelineKind, TimelineStep } from '../types'

import { isoToMs, msToIso } from './buckets'
import { stepFullWindowMs, type StepWindowSource } from './stepSegments'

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

/** 步骤完整窗口（前置等待开始 → 后置等待结束），与图上紫色带、泳道整体严格一致。 */
export function selectionFromStep(
  step: { step_id: string } & StepWindowSource,
  runStartMs: number,
  runEndMs: number,
): TimeSelection | null {
  const win = stepFullWindowMs(step)
  if (!win) return null
  return makeSelection(win.startMs, win.endMs, runStartMs, runEndMs, 'step', step.step_id)
}

/** 选中步骤的证据窗口：优先完整窗口（含前置等待）；0ms/起止缺失时回退前后各 1.5s 上下文。 */
export function selectionForStep(
  step: { step_id: string } & StepWindowSource,
  runStartMs: number,
  runEndMs: number,
): TimeSelection | null {
  const exact = selectionFromStep(step, runStartMs, runEndMs)
  if (exact) return exact
  const at = isoToMs(step.started_at) ?? isoToMs(step.ended_at)
  if (at === null) return null
  return makeSelection(at - 1500, at + 1500, runStartMs, runEndMs, 'context', step.step_id)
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
