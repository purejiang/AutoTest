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
  const scripts = [
    {
      id: 's1',
      name: '下单主流程',
      step_count: 8,
      data: { variables: {}, required_variables: [], steps: [] },
    },
    {
      id: 's2',
      name: '登录冒烟',
      step_count: 8,
      data: { variables: { account: '' }, required_variables: ['account'], steps: [] },
    },
  ]
  return {
    useScript: () => ({ data: ref(null) }),
    useScripts: () => ({ data: ref({ items: scripts, total: scripts.length }), isPending: ref(false) }),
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
    canStart: computed(() => true),
    startError: ref(null),
    paused: ref(false),
    currentStepLabel: computed(() => '第 1 / 8 步'),
    queueMode: false,
    startQueue: vi.fn(),
    stop: vi.fn(),
  }
  const wrapper = mount(AutoControlPanel, {
    props: { serial: 'dev-1', deviceName: 'Pixel 8', deviceOnline: true },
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
    expect(wrapper.text()).toContain('AI 助手')
    expect(wrapper.text()).toContain('即将上线')
    expect(wrapper.text()).toContain('按添加顺序执行 · 失败即停')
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

  it('removes the selected item through the queue store', async () => {
    const { wrapper, queue } = mountPanel()
    await wrapper.find('.qi-remove').trigger('click')
    expect(queue.items).toHaveLength(0)
  })

  it('shows the empty queue hint when there are no items', () => {
    const { wrapper } = mountPanel(false)
    expect(wrapper.text()).toContain('队列为空')
    expect(wrapper.text()).toContain('添加脚本')
  })

  it('renders the environment line with device and host', () => {
    const { wrapper } = mountPanel()
    expect(wrapper.text()).toContain('Pixel 8 · 在线')
    expect(wrapper.find('.console-envline').exists()).toBe(true)
  })
})