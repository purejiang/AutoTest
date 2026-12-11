// 节点超时 / 等待超时 / 停顿 / 最坏耗时的纯计算（NodeTimingSection 与单测共用）。
//
// 与引擎保持一致的关键点（backend/app/runner/engine.py）：
// - 节点超时只覆盖**单次动作**：含解析目标（定位轮询）与手势时长，不含执行条件、前后停顿与重试间隔；
//   暂停时间不计（活跃时间口径）；每次重试各有一个全新窗口。
// - wait 节点未显式设置节点超时时，引擎按「等待时长 + 2s」自动抬升（WAIT_TIMEOUT_BUFFER_MS）。
// - 长按 / 滑动 / 拖拽的节点超时下限 = duration_ms + 2s，显式值同样会被抬到该下限。
// - 截图节点未显式设置时按 engine.screenshot_timeout_ms（默认 60s）抬升。
// - sub_script 节点未显式设置时不再用脚本默认 8s，最多到引擎单节点上限。
import type { Retry, StepNode } from '@/types/api'

/** 引擎给 wait 的等待时长预留的余量（engine.WAIT_TIMEOUT_BUFFER_MS）。 */
export const WAIT_TIMEOUT_BUFFER_MS = 2000
export const STEP_TIMEOUT_MIN_MS = 100
export const STEP_TIMEOUT_MAX_MS = 600_000
/** engine.screenshot_timeout_ms 的默认值。 */
export const SCREENSHOT_TIMEOUT_FLOOR_MS = 60_000

/** wait 节点自身的等待时长（sleep 的 ms / until 的 timeout_ms）；非 wait 返回 null。 */
export function waitDurationMs(node: StepNode): number | null {
  if (node.type !== 'wait') return null
  const params = node.params as { mode?: string; ms?: number; timeout_ms?: number }
  // 与 UI/后端 schema 默认值一致：until 默认 5000ms，sleep 默认 1000ms。
  const duration = params.mode === 'sleep' ? (params.ms ?? 1000) : (params.timeout_ms ?? 5000)
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0) return null
  return Math.round(duration)
}

/** 继承节点超时时，引擎会把 wait 的等待时长 + 2s 作为下限；非 wait 返回 null。 */
export function autoNodeTimeoutMs(node: StepNode): number | null {
  const wait = waitDurationMs(node)
  if (wait === null) return null
  return Math.min(wait + WAIT_TIMEOUT_BUFFER_MS, STEP_TIMEOUT_MAX_MS)
}

/** 手势动作本身的时长（长按 / 滑动 / 拖拽的 duration_ms）；非手势返回 null。 */
export function gestureDurationMs(node: StepNode): number | null {
  if (node.type !== 'long_click' && node.type !== 'swipe' && node.type !== 'drag') return null
  const fallback = node.type === 'drag' ? 1000 : node.type === 'swipe' ? 300 : 800
  const raw = (node.params as { duration_ms?: unknown })?.duration_ms
  const value = typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback
  return value > 0 ? Math.round(value) : null
}

/**
 * 显式节点超时小于「等待 + 2s」时会被提前截断：返回可操作的提醒数据。
 * 与 engine 一样只在 wait 节点、且节点超时显式设置时成立。
 */
export function waitTimeoutCut(node: StepNode): { node: number; needed: number; wait: number } | null {
  const wait = waitDurationMs(node)
  if (wait === null || node.timeout_ms === null || node.timeout_ms === undefined) return null
  const needed = Math.min(wait + WAIT_TIMEOUT_BUFFER_MS, STEP_TIMEOUT_MAX_MS)
  const timeout = Number(node.timeout_ms)
  if (!Number.isFinite(timeout) || timeout >= needed) return null
  return { node: timeout, needed, wait }
}

/** 该节点实际生效的节点超时（估算值，用于界面提示；引擎还有总预算等兜底）。 */
export function effectiveNodeTimeoutMs(node: StepNode, defaultTimeoutMs: number): number {
  const explicit = node.timeout_ms
  let value = explicit ?? defaultTimeoutMs
  const gesture = gestureDurationMs(node)
  if (gesture !== null) value = Math.max(value, gesture + WAIT_TIMEOUT_BUFFER_MS)
  if (explicit === null || explicit === undefined) {
    if (node.type === 'wait') {
      const wait = waitDurationMs(node)
      if (wait !== null) value = Math.max(value, wait + WAIT_TIMEOUT_BUFFER_MS)
    } else if (node.type === 'screenshot') {
      value = Math.max(value, SCREENSHOT_TIMEOUT_FLOOR_MS)
    } else if (node.type === 'sub_script') {
      // 引擎对未显式设置的 sub_script 一路抬到单节点上限：整段子脚本不被 8s 默认值切断。
      value = Math.max(value, STEP_TIMEOUT_MAX_MS)
    }
  }
  return Math.min(Math.max(Math.round(value), STEP_TIMEOUT_MIN_MS), STEP_TIMEOUT_MAX_MS)
}

/** 「0 = 跟随脚本默认」的停顿语义：非 0 覆盖，0 取脚本默认。 */
export function resolveStepDelayMs(value: number | null | undefined, fallback: number): number {
  const own = Number(value ?? 0)
  if (Number.isFinite(own) && own > 0) return Math.round(own)
  return Math.max(0, Math.round(Number(fallback ?? 0)))
}

export interface WorstCaseInput {
  node: StepNode
  defaultTimeoutMs: number
  /** 解析后的重试策略（节点值或脚本默认）；null/不重试为 null。 */
  defaultRetry: Retry | null
  defaultDelayBeforeMs: number
  defaultDelayAfterMs: number
}

/**
 * 本节点最坏耗时（估算）：条件超时 + 停顿前 + 尝试次数 × 节点超时 + (尝试次数 − 1) × 重试间隔 + 停顿后。
 * 不含子脚本内部节点的实际耗时（容器只按自己的节点超时计）。
 */
export function worstCaseMs(input: WorstCaseInput): number {
  const { node } = input
  const attempts = 1 + Math.max(0, Math.round(Number(input.defaultRetry?.count ?? 0)))
  const interval = Math.max(0, Math.round(Number(input.defaultRetry?.interval_ms ?? 0)))
  const timeout = effectiveNodeTimeoutMs(node, input.defaultTimeoutMs)
  const when = node.when ? Math.max(0, Math.round(Number(node.when.timeout_ms ?? 0))) : 0
  const before = resolveStepDelayMs(node.delay_before_ms, input.defaultDelayBeforeMs)
  const after = resolveStepDelayMs(node.delay_after_ms, input.defaultDelayAfterMs)
  return when + before + attempts * timeout + (attempts - 1) * interval + after
}
