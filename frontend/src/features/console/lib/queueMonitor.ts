// 队列监控进度（纯函数）：把当前运行的实时叶子节点进度分摊到各队列项，
// 并按步骤数加权算出顶部总进度。队列项在运行前只有 stepCount 快照，
// 当前项用实时叶子计数更准，已结束项按脚本完成/未开始计。
import type { QueueItem } from './queue'

export interface QueueItemProgress {
  done: number
  total: number
  percent: number
}

export interface CurrentRunProgress {
  done: number
  total: number
  percent: number
}

export interface QueueMonitorProgress {
  /** 0-100，所有脚本按步骤数加权。 */
  overallPercent: number
  /** 队列已完成节点数 / 计划节点总数（全部脚本）。 */
  overallDone: number
  overallTotal: number
  byUid: Record<string, QueueItemProgress>
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(100, Math.round(value)))
}

export function queueMonitorProgress(
  items: readonly QueueItem[],
  currentUid: string | null,
  current: CurrentRunProgress,
): QueueMonitorProgress {
  const byUid: Record<string, QueueItemProgress> = {}
  let doneSum = 0
  let totalSum = 0
  let fallbackSum = 0

  for (const item of items) {
    const snapshotTotal = Math.max(0, item.stepCount)
    const live = item.uid === currentUid && item.status !== 'pending' && item.status !== 'skipped'
    let total = snapshotTotal
    let done = 0
    let percent = 0

    if (live && current.total > 0) {
      total = current.total
      done = Math.max(0, Math.min(current.done, total))
      percent = clampPercent(current.percent)
    } else if (item.status === 'passed' || item.status === 'partial') {
      done = snapshotTotal
      percent = 100
    } else if (live) {
      percent = clampPercent(current.percent)
      done = snapshotTotal > 0 ? Math.round((snapshotTotal * percent) / 100) : 0
    }

    byUid[item.uid] = { done, total, percent }
    doneSum += total > 0 ? done : 0
    totalSum += total
    fallbackSum += percent
  }

  const overallPercent =
    totalSum > 0
      ? clampPercent((doneSum / totalSum) * 100)
      : items.length > 0
        ? clampPercent(fallbackSum / items.length)
        : 0

  return { overallPercent, overallDone: doneSum, overallTotal: totalSum, byUid }
}
