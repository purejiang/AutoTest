import { flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, effectScope, nextTick, ref, type Ref } from 'vue'

import { useRunQueueStore } from '@/stores/runQueue'

interface ActiveRun {
  id: number
  script_id: string
  script_name: string
  status: string
}

interface ActiveRunQueryMock {
  data: Ref<{ run: ActiveRun | null } | undefined>
  fetched: Ref<boolean>
  refetch: () => Promise<unknown>
}

// 受控的「活跃运行」查询：data / isFetchedAfterMount 由用例驱动，
// 用来复现「挂载瞬间回放缓存 → 按缓存恢复监控」的问题。
const query = vi.hoisted(() => ({} as ActiveRunQueryMock))

vi.mock('@/api/runs', async () => {
  const { ref: vueRef } = await import('vue')
  const cachedRun: ActiveRun = {
    id: 7,
    script_id: 's1',
    script_name: '上次的旧运行',
    status: 'running',
  }
  query.data = vueRef({ run: cachedRun })
  query.fetched = vueRef(false)
  query.refetch = vi.fn(async () => {
    query.fetched.value = true
    return { data: query.data.value }
  })
  return {
    useActiveRun: () => ({
      data: query.data,
      isFetchedAfterMount: query.fetched,
      dataUpdatedAt: vueRef(0),
      refetch: query.refetch,
    }),
    useStartRun: () => ({ mutateAsync: vi.fn() }),
  }
})

vi.mock('@/features/runs/useLiveRun', async () => {
  const { computed: vueComputed, ref: vueRef } = await import('vue')
  return {
    useLiveRun: () => ({
      liveStatus: vueRef(''),
      statusMeta: vueComputed(() => ({ label: '未知', tone: 'gray' })),
      active: vueRef(false),
      isPaused: vueRef(false),
      isRunning: vueRef(false),
      run: vueComputed(() => null),
      runQuery: { data: vueRef(null), refetch: vi.fn() },
      ws: { clear: vi.fn(), status: vueRef(null), events: vueRef([]) },
      elapsedText: vueComputed(() => ''),
      elapsed: { elapsed: vueComputed(() => 0) },
      currentStepLabel: vueComputed(() => ''),
      currentStepName: vueComputed(() => ''),
      stepRows: vueComputed(() => []),
      currentStepKey: vueComputed(() => ''),
      percent: vueComputed(() => 0),
      counts: vueComputed(() => ({ passed: 0, failed: 0, handled: 0 })),
      terminalTitle: vueComputed(() => ''),
      progressTone: vueComputed(() => ''),
      currentStepElapsedText: vueComputed(() => ''),
      stepStatus: () => ({ label: '', tone: 'gray' }),
      isRowRunning: () => false,
      withDuration: (text: string) => text,
      subScriptPlans: vueComputed(() => []),
      scriptStepById: vueComputed(() => new Map()),
    }),
  }
})

vi.mock('@/features/runs/useRunActions', () => ({
  useRunActions: () => ({
    pauseMutation: { mutate: vi.fn() },
    resumeMutation: { mutate: vi.fn() },
    stopMutation: { mutateAsync: vi.fn() },
  }),
}))

// 必须在 mock 之后导入（mock 是提升的，这里只是让依赖关系显式）。
import { useQueueRunner } from './useQueueRunner'

function mountRunner() {
  const scope = effectScope()
  const runner = scope.run(() => useQueueRunner({ serial: ref('dev-1') }))
  if (!runner) throw new Error('scope returned undefined')
  return { runner, scope }
}

describe('useQueueRunner · 挂载恢复监控', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    // 每个用例从「缓存里有一个旧的活跃运行快照」开始；ref 是模块级单例，需重置。
    query.data.value = {
      run: { id: 7, script_id: 's1', script_name: '上次的旧运行', status: 'running' },
    }
    query.fetched.value = false
  })

  it('不拿缓存里的活跃运行恢复监控，只认挂载后真正拉到的数据', async () => {
    const { runner, scope } = mountRunner()
    await flushPromises()

    // 缓存里有「上次运行中」的快照，但还没真正拉取 → 不应弹出监控
    expect(runner.monitorVisible.value).toBe(false)

    // 真正拉取后：没有活跃运行 → 仍不显示（用户已关闭监控的常见场景）
    query.fetched.value = true
    query.data.value = { run: null }
    await nextTick()
    await flushPromises()
    expect(runner.monitorVisible.value).toBe(false)

    // 真正拉取到活跃运行 → 接管监控（刷新页面后运行还在的场景）
    query.data.value = {
      run: { id: 9, script_id: 's2', script_name: '正在跑的新运行', status: 'running' },
    }
    await nextTick()
    expect(runner.monitorVisible.value).toBe(true)
    expect(runner.runId.value).toBe(9)
    expect(runner.runTitle.value).toBe('正在跑的新运行')

    scope.stop()
  })

  it('队列状态停在运行中但后端已无活跃运行 → 收尾并解锁队列', async () => {
    const queue = useRunQueueStore()
    queue.add([{ scriptId: 's1', scriptName: '脚本一', stepCount: 2, variableCount: 0 }])
    const item = queue.items[0]!
    queue.setItem(item.uid, 'running')
    queue.setCurrent(item.uid)
    queue.setStatus('running')

    const { runner, scope } = mountRunner()
    await flushPromises()
    query.fetched.value = true
    query.data.value = { run: null }
    await nextTick()
    await flushPromises()

    expect(runner.monitorVisible.value).toBe(false)
    expect(queue.status).toBe('stopped')
    expect(queue.items[0]!.status).toBe('stopped')
    expect(queue.currentUid).toBeNull()

    scope.stop()
  })
})
