// 步骤泳道与节点完整窗口纯几何计算。
// 全局唯一「节点完整窗口」= [前置等待开始, 后置等待结束] = [started_at - before_wait_ms, ended_at]
// （无 timing 或 before_wait_ms=0 时即 [started_at, ended_at]）。
// 紫色色带、泳道三段一体条、选中描边框、右侧证据窗口、左列表起止时间全部对齐这一区间。
import type { TimelineStep } from '../types'

import { isoToMs } from './buckets'

export type StepSegmentKind = 'before' | 'exec' | 'after'

export interface StepLaneSegment {
  kind: StepSegmentKind
  startMs: number
  endMs: number
}

export interface StepWindowSource {
  started_at: string | null
  ended_at: string | null
  timing?: TimelineStep['timing']
}

export interface StepLaneItem {
  step: TimelineStep
  lane: number
  /** 完整窗口最左端（前置等待开始 ms，恒等于 segments[0].startMs）。 */
  leftMs: number
  /** 完整窗口最右端（后置等待结束 ms，恒等于 ended_at）。 */
  rightMs: number
  segments: StepLaneSegment[]
}

export interface StepLaneLayout {
  items: StepLaneItem[]
  laneCount: number
}

/** 嵌套子脚本/重叠步骤分行显示，行数封顶避免泳道过高。 */
export const MAX_STEP_LANES = 4

/** 节点完整窗口：前置等待开始 → 后置等待结束；无 timing / before_wait_ms=0 时即 [started_at, ended_at]。 */
export function stepFullWindowMs(step: StepWindowSource): { startMs: number; endMs: number } | null {
  const startedMs = isoToMs(step.started_at)
  const endMs = isoToMs(step.ended_at)
  if (startedMs === null || endMs === null || endMs < startedMs) return null
  const beforeMs = step.timing ? Math.max(0, Math.round(Number(step.timing.before_wait_ms) || 0)) : 0
  return { startMs: startedMs - beforeMs, endMs }
}

/** 有有效 timing 时返回执行段墙钟区间 [started_at, exec_ended_at]；否则返回 null。 */
export function execWindowMs(step: TimelineStep): { startMs: number; endMs: number } | null {
  if (!step.timing) return null
  const startMs = isoToMs(step.started_at)
  const endMs = isoToMs(step.timing.exec_ended_at)
  if (startMs === null || endMs === null || endMs < startMs) return null
  return { startMs, endMs }
}

/** 完整窗口内的三段拼接：前置(浅灰) → 执行(状态色) → 后置(中灰)，首尾严格等于完整窗口两端。 */
export function stepSegments(step: TimelineStep): StepLaneSegment[] {
  const win = stepFullWindowMs(step)
  if (!win) return []
  const startedMs = isoToMs(step.started_at) ?? win.startMs
  const endMs = win.endMs
  const rawExecEnd = isoToMs(step.timing?.exec_ended_at ?? null)
  const execEndMs =
    rawExecEnd !== null ? Math.min(Math.max(rawExecEnd, startedMs), endMs) : endMs

  const segments: StepLaneSegment[] = []
  if (win.startMs < startedMs) {
    segments.push({ kind: 'before', startMs: win.startMs, endMs: startedMs })
  }
  if (execEndMs > startedMs || segments.length === 0) {
    segments.push({ kind: 'exec', startMs: startedMs, endMs: execEndMs })
  }
  if (endMs > execEndMs) {
    segments.push({ kind: 'after', startMs: execEndMs, endMs })
  }
  return segments
}

/** 构建步骤泳道：按完整窗口 [startMs, endMs] 顺序贪心分行（嵌套/重叠步骤分到不同行）。 */
export function buildStepLanes(steps: TimelineStep[]): StepLaneLayout {
  const entries: Array<{ step: TimelineStep; segments: StepLaneSegment[]; leftMs: number; rightMs: number }> = []
  for (const step of steps) {
    const segments = stepSegments(step)
    if (segments.length === 0) continue
    entries.push({
      step,
      segments,
      leftMs: segments[0]!.startMs,
      rightMs: segments[segments.length - 1]!.endMs,
    })
  }
  entries.sort(
    (a, b) => a.leftMs - b.leftMs || a.step.step_result_id - b.step.step_result_id,
  )

  const laneEnds: number[] = []
  const items: StepLaneItem[] = []
  for (const entry of entries) {
    let lane = laneEnds.findIndex((endMs) => endMs <= entry.leftMs)
    if (lane < 0) {
      lane = laneEnds.length
      laneEnds.push(entry.rightMs)
    } else {
      laneEnds[lane] = entry.rightMs
    }
    if (lane >= MAX_STEP_LANES) lane = lane % MAX_STEP_LANES
    items.push({
      step: entry.step,
      lane,
      leftMs: entry.leftMs,
      rightMs: entry.rightMs,
      segments: entry.segments,
    })
  }

  items.sort((a, b) => a.lane - b.lane || a.leftMs - b.leftMs || a.step.step_result_id - b.step.step_result_id)
  return { items, laneCount: Math.max(1, Math.min(MAX_STEP_LANES, laneEnds.length)) }
}
