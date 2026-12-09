// 控制台运行队列的纯状态机（无 Vue / 无接口依赖，便于单测）。
//
// 语义（v0.3.0 D11）：
// - 前端编排，按添加顺序串行创建运行；单脚本运行就是队列里只有一项。
// - fail-fast：某一项「真正失败/停止」即停，剩余项标 skipped，队列 failed/stopped；
//   partial（有已忽略失败、无未处理失败）视为可继续，下一项照常执行。
// - 运行中不允许改队列（UI 层禁用），这里只保证状态迁移是纯函数、可预测。
// - Pinia store（stores/runQueue.ts）+ localStorage 持久化只负责「记住队列内容」，
//   执行细节交给 features/console/composables/useQueueRunner.ts。

import type { RunStatus } from '@/types/api'

export type QueueItemStatus = 'pending' | 'running' | 'passed' | 'partial' | 'failed' | 'stopped' | 'skipped'

export type QueueRunState = 'idle' | 'running' | 'paused' | 'stopped' | 'failed' | 'done'

/** 队列项：只存恢复队列所需的稳定信息；脚本变量默认值在运行前按 id 重新读取。 */
export interface QueueItem {
  /** 队列内唯一 id（随机），脚本可被移出后重新加入，不能用 scriptId 当 key。 */
  uid: string
  scriptId: string
  scriptName: string
  /** 添加时的步骤数快照，只用于展示；真实步数以运行时脚本为准。 */
  stepCount: number
  /** 添加时的变量个数快照，只用于展示。 */
  variableCount: number
  /** 运行参数覆盖（键 = 脚本变量名，值 = 覆盖值）；空对象表示用脚本默认值。 */
  variables: Record<string, string>
  status: QueueItemStatus
}

/** 添加队列时的输入（status/uid 由函数补全）。 */
export interface QueueItemInput {
  uid?: string
  scriptId: string
  scriptName: string
  stepCount?: number
  variableCount?: number
  variables?: Record<string, string>
}

let uidCounter = 0

/** 队列项 uid：浏览器支持 randomUUID 时用它，否则退化为进程内递增。 */
export function newQueueUid(): string {
  const cryptoApi = typeof globalThis.crypto !== 'undefined' ? globalThis.crypto : undefined
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID()
  uidCounter += 1
  return `q-${Date.now().toString(36)}-${uidCounter}`
}

export function createQueueItem(input: QueueItemInput): QueueItem {
  return {
    uid: input.uid ?? newQueueUid(),
    scriptId: input.scriptId,
    scriptName: input.scriptName,
    stepCount: Math.max(0, Math.round(input.stepCount ?? 0)),
    variableCount: Math.max(0, Math.round(input.variableCount ?? 0)),
    variables: { ...(input.variables ?? {}) },
    status: 'pending',
  }
}

/**
 * 批量加入队列：保持传入顺序，按 scriptId 去重（已在队列里的脚本不重复添加），
 * 返回新数组而非原地修改，方便 Pinia/测试断言。
 */
export function addQueueItems(items: readonly QueueItem[], additions: readonly QueueItemInput[]): QueueItem[] {
  const known = new Set(items.map((item) => item.scriptId))
  const next = [...items]
  for (const addition of additions) {
    if (known.has(addition.scriptId)) continue
    known.add(addition.scriptId)
    next.push(createQueueItem(addition))
  }
  return next
}

export function removeQueueItem(items: readonly QueueItem[], uid: string): QueueItem[] {
  return items.filter((item) => item.uid !== uid)
}

/**
 * 上移/下移一项（delta = -1 / +1）。越界、找不到或 delta=0 时原样返回（新数组）。
 * 顺序即执行顺序；运行中不允许调整由调用方（store.canEdit / UI 禁用）保证。
 */
export function moveQueueItem(items: readonly QueueItem[], uid: string, delta: number): QueueItem[] {
  const index = items.findIndex((item) => item.uid === uid)
  if (index < 0 || delta === 0) return [...items]
  const target = index + delta
  if (target < 0 || target >= items.length) return [...items]
  const next = [...items]
  const [moved] = next.splice(index, 1)
  if (moved === undefined) return [...items]
  next.splice(target, 0, moved)
  return next
}

export function clearQueue(): QueueItem[] {
  return []
}

/** 把队列清空后恢复成「可运行」状态（状态机仍由调用方决定）。 */
export function resetQueueItems(items: readonly QueueItem[]): QueueItem[] {
  return items.map((item) => ({ ...item, status: 'pending' as const }))
}

export function updateQueueItem(
  items: readonly QueueItem[],
  uid: string,
  patch: Partial<Omit<QueueItem, 'uid'>>,
): QueueItem[] {
  return items.map((item) => (item.uid === uid ? { ...item, ...patch } : item))
}

export function setItemStatus(
  items: readonly QueueItem[],
  uid: string,
  status: QueueItemStatus,
): QueueItem[] {
  return updateQueueItem(items, uid, { status })
}

/** 下一个待运行项（顺序执行入口）。 */
export function nextPendingItem(items: readonly QueueItem[]): QueueItem | null {
  return items.find((item) => item.status === 'pending') ?? null
}

/** 当前正在运行的项。 */
export function runningItem(items: readonly QueueItem[]): QueueItem | null {
  return items.find((item) => item.status === 'running') ?? null
}

/** fail-fast：当前项结束后，把尚未开始的项标记为 skipped。 */
export function skipPendingQueueItems(
  items: readonly QueueItem[],
  status: QueueItemStatus = 'skipped',
): QueueItem[] {
  return items.map((item) => (item.status === 'pending' ? { ...item, status } : item))
}

export interface QueueCounts {
  total: number
  pending: number
  running: number
  passed: number
  partial: number
  failed: number
  stopped: number
  skipped: number
  /** 已有终态的项（含 skipped）。 */
  done: number
}

export function queueCounts(items: readonly QueueItem[]): QueueCounts {
  const counts: QueueCounts = {
    total: items.length,
    pending: 0,
    running: 0,
    passed: 0,
    partial: 0,
    failed: 0,
    stopped: 0,
    skipped: 0,
    done: 0,
  }
  for (const item of items) {
    counts[item.status] += 1
    if (item.status !== 'pending' && item.status !== 'running') counts.done += 1
  }
  return counts
}

/** 进度百分比（0-100，按项计，不是按步骤）。 */
export function queuePercent(items: readonly QueueItem[]): number {
  const counts = queueCounts(items)
  if (counts.total === 0) return 0
  return Math.min(100, Math.round((counts.done / counts.total) * 100))
}

/** 是否有可运行的项（队列非空且至少一项 pending）。 */
export function hasRunnableItem(items: readonly QueueItem[]): boolean {
  return nextPendingItem(items) !== null
}

/** 把运行终态映射成队列项状态：partial 是“已忽略失败”，仍可继续下一项。 */
export function queueItemStatusFromRun(status?: RunStatus | string | null): QueueItemStatus {
  if (status === 'succeeded') return 'passed'
  if (status === 'partial') return 'partial'
  if (status === 'stopped' || status === 'aborted' || status === 'interrupted') return 'stopped'
  return 'failed'
}

export interface QueueAdvance {
  /** 当前项结束后的队列状态。 */
  queueState: QueueRunState
  /** 是否继续自动下一项（passed / partial 都继续；failed/stopped 才停）。 */
  continueNext: boolean
}

/**
 * 当前项结束后的推进决策（纯函数）：
 * - 通过或部分通过且还有待运行项 → 继续，队列保持 running；
 * - 通过或部分通过且没有待运行项 → done；
 * - 真正失败/停止 → 队列 failed/stopped，停止，剩余项交给 skipPendingQueueItems。
 */
export function decideQueueAdvance(
  items: readonly QueueItem[],
  finishedItemStatus: QueueItemStatus,
): QueueAdvance {
  if (finishedItemStatus === 'passed' || finishedItemStatus === 'partial') {
    const hasNext = nextPendingItem(items) !== null
    return { queueState: hasNext ? 'running' : 'done', continueNext: hasNext }
  }
  return {
    queueState: finishedItemStatus === 'stopped' ? 'stopped' : 'failed',
    continueNext: false,
  }
}

/** 队列是否处于「有运行在进行」的状态（用于锁设备/锁队列）。 */
export function isQueueActiveState(state: QueueRunState): boolean {
  return state === 'running' || state === 'paused'
}

/** DEVICE_BUSY（409）是可重试的：上一项收尾/镜像释放通常几百毫秒内完成。 */
export function isRetryableStartError(code: string | undefined | null): boolean {
  return code === 'DEVICE_BUSY' || code === 'CONFLICT'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringVariables(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {}
  const out: Record<string, string> = {}
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string') out[key] = item
  }
  return out
}

/**
 * 反序列化 localStorage：丢弃坏数据、去重、把残留的 running/paused 重置为 pending
 * （页面刷新后执行器已经不存在，不能停留在“运行中”假状态）。
 */
export function normalizePersistedItems(value: unknown): QueueItem[] {
  if (!Array.isArray(value)) return []
  const items: QueueItem[] = []
  const seen = new Set<string>()
  for (const raw of value) {
    if (!isRecord(raw)) continue
    const scriptId = typeof raw.scriptId === 'string' ? raw.scriptId.trim() : ''
    if (!scriptId || seen.has(scriptId)) continue
    seen.add(scriptId)
    items.push({
      uid: typeof raw.uid === 'string' && raw.uid ? raw.uid : newQueueUid(),
      scriptId,
      scriptName: typeof raw.scriptName === 'string' && raw.scriptName ? raw.scriptName : scriptId,
      stepCount: typeof raw.stepCount === 'number' && Number.isFinite(raw.stepCount) ? Math.max(0, raw.stepCount) : 0,
      variableCount:
        typeof raw.variableCount === 'number' && Number.isFinite(raw.variableCount)
          ? Math.max(0, raw.variableCount)
          : 0,
      variables: stringVariables(raw.variables),
      // 刷新后执行器已不存在：恢复出来的项一律回到待运行，避免“假运行中”。
      status: 'pending',
    })
  }
  return items
}

/** 队列展示标签（中文），与 StatusTag tone 一起用。 */
export function queueItemStatusMeta(status: QueueItemStatus): {
  label: string
  tone: 'gray' | 'blue' | 'green' | 'red' | 'amber'
} {
  switch (status) {
    case 'running':
      return { label: '运行中', tone: 'blue' }
    case 'passed':
      return { label: '已完成', tone: 'green' }
    case 'partial':
      return { label: '部分通过', tone: 'amber' }
    case 'failed':
      return { label: '失败', tone: 'red' }
    case 'stopped':
      return { label: '已停止', tone: 'amber' }
    case 'skipped':
      return { label: '已取消', tone: 'gray' }
    default:
      return { label: '待运行', tone: 'gray' }
  }
}
