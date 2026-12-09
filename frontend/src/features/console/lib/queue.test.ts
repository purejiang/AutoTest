import { describe, expect, it } from 'vitest'

import {
  addQueueItems,
  clearQueue,
  createQueueItem,
  decideQueueAdvance,
  hasRunnableItem,
  isQueueActiveState,
  isRetryableStartError,
  moveQueueItem,
  nextPendingItem,
  normalizePersistedItems,
  queueCounts,
  queueItemStatusFromRun,
  queueItemStatusMeta,
  queuePercent,
  removeQueueItem,
  resetQueueItems,
  runningItem,
  setItemStatus,
  skipPendingQueueItems,
} from './queue'

const item = (scriptId: string, name = scriptId) =>
  createQueueItem({ scriptId, scriptName: name, stepCount: 3, variableCount: 1, uid: `uid-${scriptId}` })

describe('run queue · 添加与去重', () => {
  it('按传入顺序追加，并补全 status=pending', () => {
    const queue = addQueueItems([], [item('a'), item('b'), item('c')])
    expect(queue.map((entry) => entry.scriptId)).toEqual(['a', 'b', 'c'])
    expect(queue.every((entry) => entry.status === 'pending')).toBe(true)
  })

  it('同一脚本重复添加会被忽略（已在队列中的不重复）', () => {
    const queue = addQueueItems([item('a'), item('b')], [item('b'), item('c'), item('a')])
    expect(queue.map((entry) => entry.scriptId)).toEqual(['a', 'b', 'c'])
  })

  it('重复添加时保留原队列项（uid/参数/状态不变）', () => {
    const original = addQueueItems([], [{ ...item('a'), variables: { account: '1' } }])
    const queue = addQueueItems(original, [{ ...item('a'), variables: { account: '2' } }])
    expect(queue).toHaveLength(1)
    expect(queue[0]).toBe(original[0])
    expect(queue[0].variables).toEqual({ account: '1' })
  })
})

describe('run queue · 移出/清空/顺序', () => {
  it('移出指定项后其余项顺序不变', () => {
    const queue = removeQueueItem(addQueueItems([], [item('a'), item('b'), item('c')]), 'uid-b')
    expect(queue.map((entry) => entry.scriptId)).toEqual(['a', 'c'])
  })

  it('moveQueueItem 上移/下移改变执行顺序', () => {
    const queue = addQueueItems([], [item('a'), item('b'), item('c')])
    expect(moveQueueItem(queue, 'uid-c', -1).map((entry) => entry.scriptId)).toEqual([
      'a',
      'c',
      'b',
    ])
    expect(moveQueueItem(queue, 'uid-a', 1).map((entry) => entry.scriptId)).toEqual(['b', 'a', 'c'])
  })

  it('moveQueueItem 越界/未知 uid 时原样返回', () => {
    const queue = addQueueItems([], [item('a'), item('b')])
    expect(moveQueueItem(queue, 'uid-a', -1)).toEqual(queue)
    expect(moveQueueItem(queue, 'uid-b', 1)).toEqual(queue)
    expect(moveQueueItem(queue, 'ghost', 1)).toEqual(queue)
    expect(moveQueueItem(queue, 'uid-a', 0)).toEqual(queue)
    // 不原地修改
    expect(queue.map((entry) => entry.scriptId)).toEqual(['a', 'b'])
  })

  it('清空后为空且没有可运行项', () => {
    expect(clearQueue()).toEqual([])
    expect(hasRunnableItem([])).toBe(false)
  })

  it('nextPendingItem 永远取第一个 pending，跳过已结束项', () => {
    let queue = addQueueItems([], [item('a'), item('b'), item('c')])
    queue = setItemStatus(queue, 'uid-a', 'passed')
    queue = setItemStatus(queue, 'uid-b', 'running')
    expect(nextPendingItem(queue)?.scriptId).toBe('c')
    expect(runningItem(queue)?.scriptId).toBe('b')
  })

  it('resetQueueItems 把终态项恢复成待运行（重新运行队列）', () => {
    let queue = addQueueItems([], [item('a'), item('b')])
    queue = setItemStatus(queue, 'uid-a', 'passed')
    queue = setItemStatus(queue, 'uid-b', 'failed')
    const reset = resetQueueItems(queue)
    expect(reset.map((entry) => entry.status)).toEqual(['pending', 'pending'])
  })
})

describe('run queue · fail-fast 推进', () => {
  it('通过且后面还有项 → 继续，队列保持 running', () => {
    const queue = addQueueItems([], [item('a'), item('b')])
    const running = setItemStatus(queue, 'uid-a', 'passed')
    expect(decideQueueAdvance(running, 'passed')).toEqual({ queueState: 'running', continueNext: true })
  })

  it('最后一项通过 → 队列 done', () => {
    let queue = addQueueItems([], [item('a'), item('b')])
    queue = setItemStatus(queue, 'uid-a', 'passed')
    queue = setItemStatus(queue, 'uid-b', 'passed')
    expect(decideQueueAdvance(queue, 'passed')).toEqual({ queueState: 'done', continueNext: false })
  })

  it('部分通过 → 继续下一项，队列保持 running', () => {
    const queue = addQueueItems([], [item('a'), item('b')])
    const done = setItemStatus(queue, 'uid-a', 'partial')
    expect(decideQueueAdvance(done, 'partial')).toEqual({ queueState: 'running', continueNext: true })
  })

  it('最后一项部分通过 → 队列 done', () => {
    let queue = addQueueItems([], [item('a'), item('b')])
    queue = setItemStatus(queue, 'uid-a', 'passed')
    queue = setItemStatus(queue, 'uid-b', 'partial')
    expect(decideQueueAdvance(queue, 'partial')).toEqual({ queueState: 'done', continueNext: false })
  })

  it('失败 → 停止推进，队列 failed', () => {
    const queue = addQueueItems([], [item('a'), item('b')])
    expect(decideQueueAdvance(queue, 'failed')).toEqual({ queueState: 'failed', continueNext: false })
  })

  it('用户停止当前项 → 队列 stopped', () => {
    const queue = addQueueItems([], [item('a'), item('b')])
    expect(decideQueueAdvance(queue, 'stopped')).toEqual({ queueState: 'stopped', continueNext: false })
  })

  it('fail-fast 停止时剩余 pending 项全部标 skipped（不丢项）', () => {
    let queue = addQueueItems([], [item('a'), item('b'), item('c')])
    queue = setItemStatus(queue, 'uid-a', 'passed')
    queue = setItemStatus(queue, 'uid-b', 'failed')
    queue = skipPendingQueueItems(queue)
    expect(queue.map((entry) => entry.status)).toEqual(['passed', 'failed', 'skipped'])
    expect(queueCounts(queue)).toMatchObject({ total: 3, passed: 1, failed: 1, skipped: 1, done: 3 })
  })
})

describe('run queue · 状态映射与统计', () => {
  it('运行状态映射：succeeded 才算通过，stopped/aborted/interrupted 归为已停止', () => {
    expect(queueItemStatusFromRun('succeeded')).toBe('passed')
    expect(queueItemStatusFromRun('failed')).toBe('failed')
    expect(queueItemStatusFromRun('partial')).toBe('partial')
    expect(queueItemStatusFromRun('stopped')).toBe('stopped')
    expect(queueItemStatusFromRun('aborted')).toBe('stopped')
    expect(queueItemStatusFromRun('interrupted')).toBe('stopped')
    expect(queueItemStatusFromRun('')).toBe('failed')
  })

  it('进度按项统计：完成项 / 总项', () => {
    let queue = addQueueItems([], [item('a'), item('b'), item('c'), item('d')])
    queue = setItemStatus(queue, 'uid-a', 'passed')
    queue = setItemStatus(queue, 'uid-b', 'failed')
    expect(queuePercent(queue)).toBe(50)
    expect(queuePercent([])).toBe(0)
    expect(queueCounts(queue).running).toBe(0)
    queue = setItemStatus(queue, 'uid-a', 'partial')
    expect(queueCounts(queue).partial).toBe(1)
  })

  it('运行中状态只包含 running/paused', () => {
    expect(isQueueActiveState('running')).toBe(true)
    expect(isQueueActiveState('paused')).toBe(true)
    expect(isQueueActiveState('idle')).toBe(false)
    expect(isQueueActiveState('done')).toBe(false)
  })

  it('队列项状态有中文标签与 tone', () => {
    expect(queueItemStatusMeta('running')).toEqual({ label: '运行中', tone: 'blue' })
    expect(queueItemStatusMeta('passed').tone).toBe('green')
    expect(queueItemStatusMeta('partial')).toEqual({ label: '部分通过', tone: 'amber' })
    expect(queueItemStatusMeta('pending').label).toBe('待运行')
  })

  it('DEVICE_BUSY/CONFLICT 可重试，其余不重试', () => {
    expect(isRetryableStartError('DEVICE_BUSY')).toBe(true)
    expect(isRetryableStartError('CONFLICT')).toBe(true)
    expect(isRetryableStartError('DEVICE_UNAVAILABLE')).toBe(false)
    expect(isRetryableStartError(undefined)).toBe(false)
  })
})

describe('run queue · localStorage 反序列化', () => {
  it('恢复顺序与变量，并统一回到 pending', () => {
    const restored = normalizePersistedItems([
      { uid: 'u1', scriptId: 'a', scriptName: '登录', stepCount: 8, variableCount: 2, variables: { account: 'x' }, status: 'running' },
      { uid: 'u2', scriptId: 'b', scriptName: '下单', stepCount: 24, variableCount: 3, variables: {}, status: 'passed' },
    ])
    expect(restored.map((entry) => entry.scriptId)).toEqual(['a', 'b'])
    expect(restored.map((entry) => entry.status)).toEqual(['pending', 'pending'])
    expect(restored[0].variables).toEqual({ account: 'x' })
  })

  it('丢弃坏数据、去重、补全缺失字段', () => {
    const restored = normalizePersistedItems([
      null,
      'bad',
      { scriptId: 'a' },
      { scriptId: 'a', scriptName: '重复' },
      { scriptId: '  ', scriptName: '空 id' },
      { scriptId: 'b', scriptName: '下单', stepCount: 'x', variables: { account: 3, env: 'staging' } },
    ])
    expect(restored.map((entry) => entry.scriptId)).toEqual(['a', 'b'])
    expect(restored[0].scriptName).toBe('a')
    expect(restored[0].stepCount).toBe(0)
    expect(restored[1].variables).toEqual({ env: 'staging' })
    expect(restored[1].status).toBe('pending')
  })

  it('非数组输入返回空队列（旧格式/损坏 JSON）', () => {
    expect(normalizePersistedItems(null)).toEqual([])
    expect(normalizePersistedItems({ items: [] })).toEqual([])
    expect(normalizePersistedItems('[]')).toEqual([])
  })
})
