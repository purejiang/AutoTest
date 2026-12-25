import { describe, expect, it } from 'vitest'

import type { QueueItem } from './queue'
import { queueMonitorProgress } from './queueMonitor'

function queueItem(uid: string, stepCount: number, status: QueueItem['status']): QueueItem {
  return {
    uid,
    scriptId: `script-${uid}`,
    scriptName: `脚本 ${uid}`,
    stepCount,
    variableCount: 0,
    variables: {},
    status,
  }
}

describe('queueMonitorProgress', () => {
  it('按步骤数加权计算总进度，当前项用实时叶子计数', () => {
    const items = [
      queueItem('a', 2, 'running'),
      queueItem('b', 4, 'pending'),
      queueItem('c', 4, 'pending'),
    ]
    const result = queueMonitorProgress(items, 'a', { done: 1, total: 2, percent: 50 })

    expect(result.byUid.a).toEqual({ done: 1, total: 2, percent: 50 })
    expect(result.byUid.b).toEqual({ done: 0, total: 4, percent: 0 })
    // 1 / (2 + 4 + 4) = 10%
    expect(result.overallDone).toBe(1)
    expect(result.overallTotal).toBe(10)
    expect(result.overallPercent).toBe(10)
  })

  it('已完成的脚本按满进度计入，当前脚本继续实时推进', () => {
    const items = [
      queueItem('a', 2, 'passed'),
      queueItem('b', 4, 'running'),
      queueItem('c', 4, 'pending'),
    ]
    const result = queueMonitorProgress(items, 'b', { done: 2, total: 4, percent: 50 })

    expect(result.byUid.a).toEqual({ done: 2, total: 2, percent: 100 })
    expect(result.byUid.b).toEqual({ done: 2, total: 4, percent: 50 })
    // (2 + 2) / 10 = 40%
    expect(result.overallDone).toBe(4)
    expect(result.overallTotal).toBe(10)
    expect(result.overallPercent).toBe(40)
  })

  it('全部完成时总进度为 100，未开始/已取消保持 0', () => {
    const done = queueMonitorProgress(
      [queueItem('a', 3, 'passed'), queueItem('b', 3, 'partial')],
      'b',
      { done: 3, total: 3, percent: 100 },
    )
    expect(done.overallPercent).toBe(100)

    const skipped = queueMonitorProgress(
      [queueItem('a', 3, 'failed'), queueItem('b', 3, 'skipped')],
      'a',
      { done: 1, total: 3, percent: 33 },
    )
    expect(skipped.byUid.a).toEqual({ done: 1, total: 3, percent: 33 })
    expect(skipped.byUid.b).toEqual({ done: 0, total: 3, percent: 0 })
    expect(skipped.overallPercent).toBe(17)
  })

  it('没有 stepCount 快照且无实时叶子数据时退化为按百分比平均', () => {
    const result = queueMonitorProgress(
      [queueItem('a', 0, 'passed'), queueItem('b', 0, 'running')],
      'b',
      { done: 0, total: 0, percent: 50 },
    )
    expect(result.byUid.b).toEqual({ done: 0, total: 0, percent: 50 })
    expect(result.overallPercent).toBe(75)
  })
})
