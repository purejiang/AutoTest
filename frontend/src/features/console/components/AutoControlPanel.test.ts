import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, ref } from 'vue'

import { useRunQueueStore } from '@/stores/runQueue'

import { CONSOLE_RUNNER_KEY } from '../lib/consoleContext'
import AutoControlPanel from './AutoControlPanel.vue'

vi.mock('@/api/runs', async () => {
  const { ref } = await import('vue')
  return {
    useRuns: () => ({ data: ref({ items: [], total: 0 }), isPending: ref(false) }),
  }
})

vi.mock('@/api/scripts', async () => {
  const { ref } = await import('vue')
  return {
    useScript: () => ({ data: ref(null) }),
    // 子组件 AddScriptsDialog 仍用列表接口；这里给空列表即可。
    useScripts: () => ({ data: ref({ items: [], total: 0 }), isPending: ref(false) }),
  }
})

vi.mock('@/api/projects', async () => {
  const { ref } = await import('vue')
  return { useProjects: () => ({ data: ref([]) }) }
})

// 队列参数预检只按队列里的 scriptId 逐个取详情（不再一次拉几百个脚本的列表）。
const scriptsById: Record<string, object> = {
  s1: {
    id: 's1',
    name: '下单主流程',
    step_count: 8,
    data: { variables: {}, required_variables: [], steps: [] },
  },
  s2: {
    id: 's2',
    name: '登录冒烟',
    step_count: 8,
    data: { variables: { account: '' }, required_variables: ['account'], steps: [] },
  },
}

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>()
  return {
    ...actual,
    get: vi.fn(async (path: string) => {
      const id = decodeURIComponent(path.split('/').pop() ?? '')
      if (id in scriptsById) return scriptsById[id]
      throw new Error(`script not found: ${id}`)
    }),
  }
})

vi.mock('@/api/variables', async () => {
  const { ref } = await import('vue')
  return {
    useRootVariables: () => ({ data: ref({ variables: {} }) }),
    useUpdateRootVariables: () => ({ mutateAsync: vi.fn() }),
  }
})

const buttonStub = {
  props: ['disabled', 'loading', 'type', 'size', 'text', 'icon'],
  emits: ['click'],
  template: '<button :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
}

const dialogStub = {
  props: ['modelValue', 'title', 'width'],
  emits: ['update:modelValue'],
  template: '<div class="dialog-stub"><slot /><slot name="footer" /></div>',
}

function mountPanel(withItem = true) {
  const queue = useRunQueueStore()
  if (withItem) {
    queue.add([{ scriptId: 's1', scriptName: '下单主流程', stepCount: 8, variableCount: 2 }])
  }
  const runner = {
    queue,
    active: ref(false),
    starting: ref(false),
    advancing: ref(false),
    canStart: computed(() => true),
    startError: ref(null),
    paused: ref(false),
    runStatus: computed(() => ''),
    currentStepLabel: computed(() => '第 1 / 8 节点'),
    queueMode: false,
    startQueue: vi.fn(),
    stop: vi.fn(),
  }
  const wrapper = mount(AutoControlPanel, {
    props: { serial: 'dev-1' },
    global: {
      provide: { [CONSOLE_RUNNER_KEY as symbol]: runner },
      stubs: {
        'el-button': buttonStub,
        'el-dialog': dialogStub,
        'el-input': { template: '<input />' },
        'el-checkbox': { template: '<span class="cb" />' },
      },
    },
  })
  return { wrapper, runner, queue }
}

describe('AutoControlPanel', () => {
  beforeEach(() => {
    window.localStorage.clear()
    setActivePinia(createPinia())
  })

  it('renders queue items, meta and the mockup section titles', () => {
    const { wrapper } = mountPanel()
    expect(wrapper.text()).toContain('运行队列')
    expect(wrapper.text()).toContain('下单主流程')
    expect(wrapper.text()).toContain('8 步 · 2 变量')
    expect(wrapper.text()).toContain('待运行')
    expect(wrapper.text()).toContain('运行变量')
    expect(wrapper.text()).toContain('最近运行')
    expect(wrapper.text()).toContain('按添加顺序执行 · 失败即停')
    // 平台不内置 AI 入口：旧占位文案与按钮不得再出现。
    for (const removed of ['AI 助手', 'AI 操作', '即将上线', '生成脚本', '分析失败', '解释日志']) {
      expect(wrapper.text()).not.toContain(removed)
    }
  })

  it('starts the queue from the run button after a clean preflight', async () => {
    const { wrapper, runner } = mountPanel()
    const runButton = wrapper.findAll('button').find((button) => button.text().includes('运行队列'))
    expect(runButton).toBeTruthy()
    await runButton!.trigger('click')
    await flushPromises()
    expect(runner.startQueue).toHaveBeenCalledTimes(1)
  })

  it('blocks the run and opens the params dialog when required variables are missing', async () => {
    const { wrapper, queue, runner } = mountPanel(false)
    queue.add([{ scriptId: 's2', scriptName: '登录冒烟', stepCount: 8, variableCount: 1 }])
    await flushPromises()
    expect(wrapper.text()).toContain('1 个脚本缺少必填运行参数')

    const runButton = wrapper.findAll('button').find((button) => button.text().includes('运行队列'))
    await runButton!.trigger('click')
    await flushPromises()
    expect(runner.startQueue).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('以下队列项声明的必填变量')
    expect(wrapper.text()).toContain('account')
    expect(wrapper.text()).toContain('保存并运行队列')
  })

  it('shows partial success as amber instead of failed red', async () => {
    const { wrapper, queue } = mountPanel()
    const item = queue.items[0]!
    queue.setItem(item.uid, 'partial')
    queue.setCurrent(item.uid)
    await flushPromises()

    const row = wrapper.find('.console-queue-item')
    expect(row.find('.tag').classes()).toContain('amber')
    expect(row.text()).toContain('部分通过')
  })

  it('marks the running item cyan/current instead of reusing the completed green', async () => {
    const { wrapper, queue } = mountPanel()
    const item = queue.items[0]!
    queue.setItem(item.uid, 'running')
    queue.setCurrent(item.uid)
    await flushPromises()

    const row = wrapper.find('.console-queue-item')
    expect(row.classes()).toContain('is-current')
    expect(row.find('.tag').classes()).toContain('cyan')
    expect(row.text()).toContain('运行中')
  })

  it('removes the selected item through the queue store', async () => {
    const { wrapper, queue } = mountPanel()
    await wrapper.find('.qi-remove').trigger('click')
    expect(queue.items).toHaveLength(0)
  })

  it('moves queue items up/down (执行顺序 = 列表顺序)', async () => {
    const { wrapper, queue } = mountPanel(false)
    queue.add([
      { scriptId: 's1', scriptName: '脚本一', stepCount: 2, variableCount: 0 },
      { scriptId: 's2', scriptName: '脚本二', stepCount: 2, variableCount: 0 },
    ])
    await flushPromises()
    const rows = () => wrapper.findAll('.console-queue-item')
    expect(rows().map((row) => row.find('.qi-name').text())).toEqual(['脚本一', '脚本二'])

    // 第二项上移 → 顺序对调
    await rows()[1]!.findAll('.qi-move')[0]!.trigger('click')
    expect(queue.items.map((entry) => entry.scriptId)).toEqual(['s2', 's1'])

    // 第一项已经是第一个，上移按钮禁用
    expect(rows()[0]!.findAll('.qi-move')[0]!.attributes('disabled')).toBeDefined()

    // 再把它下移回去
    await rows()[0]!.findAll('.qi-move')[1]!.trigger('click')
    expect(queue.items.map((entry) => entry.scriptId)).toEqual(['s1', 's2'])
  })

  it('shows the handoff label while the queue is advancing', async () => {
    const { wrapper, runner, queue } = mountPanel()
    queue.setStatus('running')
    runner.advancing.value = true
    await flushPromises()

    const runButton = wrapper.findAll('button').find((button) => button.text().includes('准备下一个脚本'))
    expect(runButton).toBeTruthy()
    expect(wrapper.text()).toContain('正在衔接下一个脚本')
  })

  it('shows the empty queue hint when there are no items', () => {
    const { wrapper } = mountPanel(false)
    expect(wrapper.text()).toContain('队列为空')
    expect(wrapper.text()).toContain('添加脚本')
  })
})