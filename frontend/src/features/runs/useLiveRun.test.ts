import { flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref, type EffectScope, type Ref } from 'vue'

import type { Run, RunEvent, Script } from '@/types/api'

interface LiveMocksState {
  runData: Ref<Run | null>
  scriptData: Ref<Script | undefined>
  wsStatus: Ref<string | null>
  wsEvents: Ref<RunEvent[]>
}

const mocks = vi.hoisted(() => ({
  invalidateQueries: vi.fn(),
  runRefetch: vi.fn(async () => ({ data: null })),
  state: {} as LiveMocksState,
}))

vi.mock('@tanstack/vue-query', () => ({
  useQueryClient: () => ({ invalidateQueries: mocks.invalidateQueries }),
  useQuery: vi.fn(),
  useMutation: vi.fn(),
  keepPreviousData: (value: unknown) => value,
}))

vi.mock('@/api/runs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/runs')>()
  const { ref: vueRef } = await import('vue')
  mocks.state.runData = vueRef(null)
  return {
    ...actual,
    useRun: () => ({ data: mocks.state.runData, refetch: mocks.runRefetch }),
  }
})

vi.mock('@/api/scripts', async () => {
  const { ref: vueRef } = await import('vue')
  mocks.state.scriptData = vueRef(undefined)
  return {
    useScript: () => ({ data: mocks.state.scriptData }),
  }
})

vi.mock('@/api/useRunEventsWs', async () => {
  const { ref: vueRef } = await import('vue')
  mocks.state.wsStatus = vueRef<string | null>(null)
  mocks.state.wsEvents = vueRef<RunEvent[]>([])
  return {
    useRunEventsWs: () => ({ status: mocks.state.wsStatus, events: mocks.state.wsEvents }),
  }
})

import { reportKeys } from '@/api/reports'
import { runKeys } from '@/api/runs'

import { useLiveRun } from './useLiveRun'

const RUN_ID = 7

const baseRun = {
  id: RUN_ID,
  script_id: 's1',
  status: 'running',
  steps: [],
  started_at: '2026-01-01T00:00:00Z',
  ended_at: null,
  total_steps: 1,
} as unknown as Run

function event(seq: number, type: string, payload: Record<string, unknown>): RunEvent {
  return { seq, type, payload, created_at: '2026-01-01T00:00:01Z' }
}

const runFinishedEvent = event(5, 'run_finished', {
  status: 'succeeded',
  duration_ms: 1200,
  passed_steps: 1,
  failed_steps: 0,
  skipped_steps: 0,
})

let scope: EffectScope | null = null

function mountLiveRun() {
  scope = effectScope()
  return scope.run(() => useLiveRun({ runId: ref<number | null>(RUN_ID) }))!
}

/** 某个 queryKey 被 invalidate 的次数（vue-query 的 invalidateQueries 参数）。 */
function invalidationCount(key: readonly unknown[]): number {
  return mocks.invalidateQueries.mock.calls.filter(
    ([arg]) => JSON.stringify((arg as { queryKey?: unknown } | undefined)?.queryKey) === JSON.stringify(key),
  ).length
}

async function settle(): Promise<void> {
  await nextTick()
  await flushPromises()
}

beforeEach(() => {
  mocks.invalidateQueries.mockReset()
  mocks.runRefetch.mockClear()
  mocks.state.runData.value = { ...baseRun }
  mocks.state.scriptData.value = undefined
  mocks.state.wsStatus.value = 'running'
  mocks.state.wsEvents.value = []
})

afterEach(() => {
  scope?.stop()
  scope = null
})

describe('useLiveRun 报告查询刷新', () => {
  it('收到 run_finished 事件（伴随终态状态变更）时立即失效报告查询与运行列表，各一次', async () => {
    mountLiveRun()
    await settle()
    mocks.invalidateQueries.mockClear()

    // 模拟 useRunEventsWs.onEvent：先追加事件，再同步 setStatus(终态)。
    mocks.state.wsEvents.value = [...mocks.state.wsEvents.value, runFinishedEvent]
    mocks.state.wsStatus.value = 'succeeded'
    await settle()

    expect(invalidationCount(reportKeys.all)).toBe(1)
    expect(invalidationCount(runKeys.all)).toBe(1)
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: reportKeys.all })
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: runKeys.detail(RUN_ID) })
  })

  it('只收到终态 state（没有 run_finished 事件）时仍失效报告查询与运行列表', async () => {
    mountLiveRun()
    await settle()
    mocks.invalidateQueries.mockClear()

    mocks.state.wsStatus.value = 'succeeded'
    await settle()

    expect(invalidationCount(reportKeys.all)).toBe(1)
    expect(invalidationCount(runKeys.all)).toBe(1)
    expect(invalidationCount(runKeys.detail(RUN_ID))).toBe(1)
  })

  it('状态已是终态后 run_finished 事件到达仍失效报告查询（自动报告在 run_finished 前生成）', async () => {
    mountLiveRun()
    await settle()

    // 先由 run_state 进入终态（此时自动报告可能尚未生成）。
    mocks.state.wsEvents.value = [event(4, 'run_state', { status: 'succeeded' })]
    mocks.state.wsStatus.value = 'succeeded'
    await settle()
    mocks.invalidateQueries.mockClear()

    // run_finished 携带相同终态：ws.status 不变，事件 watcher 仍必须触发。
    mocks.state.wsEvents.value = [...mocks.state.wsEvents.value, runFinishedEvent]
    await settle()

    expect(invalidationCount(reportKeys.all)).toBe(1)
    expect(invalidationCount(runKeys.all)).toBe(1)
  })

  it('运行中收到节点事件不失效报告查询', async () => {
    mountLiveRun()
    await settle()
    mocks.invalidateQueries.mockClear()

    mocks.state.wsEvents.value = [event(1, 'step_started', { step_id: 's1', index: 0 })]
    await settle()

    expect(mocks.runRefetch).toHaveBeenCalled()
    expect(invalidationCount(reportKeys.all)).toBe(0)
    expect(invalidationCount(runKeys.all)).toBe(0)
  })
})
