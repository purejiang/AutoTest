// 运行状态常量与判定（单一来源）。
// 页面展示用的中文标签/色调仍在 lib/format；这里只保留纯状态集合与语义判断，
// 供 API 层、WebSocket 终态判断和组件共用，避免 partial 只加在一处。
import type { RunStatus } from '@/types/api'

export const ACTIVE_RUN_STATUSES: ReadonlySet<string> = new Set([
  'queued',
  'running',
  'paused',
  'stopping',
])

export const TERMINAL_RUN_STATUSES: ReadonlySet<string> = new Set([
  'succeeded',
  'partial',
  'failed',
  'aborted',
  'stopped',
  'interrupted',
])

export function isActiveRunStatus(status?: string | null): boolean {
  return status ? ACTIVE_RUN_STATUSES.has(status) : false
}

export function isTerminalRunStatus(status?: RunStatus | string | null): boolean {
  return status ? TERMINAL_RUN_STATUSES.has(status) : false
}

/**
 * 实时状态解析（WS + REST 两路来源）。
 *
 * 终态**不可回退**：只要 REST 轮询已经看到终态，就采用它——即使 WS 还停在旧的
 * `running`（连接半死/断线重连窗口/终态事件丢失）。反过来 WS 先收到终态时，
 * 也优先用 WS（REST 轮询可能还滞后 3s）。没有终态时才按 `ws ?? rest` 兜底。
 *
 * 这样「队列已经停了，右侧还显示运行中」这类问题最多持续一个 REST 轮询周期（约 3s），
 * 而不是一直卡到手动刷新。
 */
export function resolveLiveRunStatus(
  wsStatus?: RunStatus | string | null,
  restStatus?: RunStatus | string | null,
): RunStatus | '' {
  if (isTerminalRunStatus(restStatus)) return restStatus as RunStatus
  if (wsStatus) return wsStatus as RunStatus
  return (restStatus as RunStatus) || ''
}

/** 进度条色调：成功绿、失败/中止红、部分通过/暂停/停止中黄。 */
export function runProgressTone(status?: string | null): '' | 'green' | 'red' | 'amber' {
  if (status === 'succeeded') return 'green'
  if (status === 'failed' || status === 'aborted') return 'red'
  if (
    status === 'partial' ||
    status === 'paused' ||
    status === 'stopping' ||
    status === 'interrupted'
  ) {
    return 'amber'
  }
  return ''
}

export function runTerminalTitle(status?: string | null): string {
  switch (status) {
    case 'succeeded':
      return '运行完成'
    case 'partial':
      return '部分通过'
    case 'failed':
      return '运行失败'
    case 'aborted':
      return '运行中止'
    case 'stopped':
      return '运行已停止'
    case 'interrupted':
      return '运行被中断'
    default:
      return '运行结束'
  }
}
