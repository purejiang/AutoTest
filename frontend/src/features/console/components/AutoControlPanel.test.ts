import { mount } from '@vue/test-utils'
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
    useScripts: () => ({ data: ref({ items: [], total: 0 }), isPending: ref(false) }),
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
    queue.add([{ scriptId: 's1', scriptName: '下单主流程', stepCount: 8 }])
  }
  const runner = {
    queue,
    active: ref(false),
    starting: ref(false),
    canStart: computed(() => true),
    queueMode: false,
    startQueue: vi.fn(),
    stop: vi.fn(),
  }
  const wrapper = mount(AutoControlPanel, {
    props: { serial: 'dev-1', deviceName: 'Pixel 8' },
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

  it('renders queue items, counts and the selected item summary', () => {
    const { wrapper } = mountPanel()
    expect(wrapper.text()).toContain('运行队列')
    expect(wrapper.text()).toContain('下单主流程')
    expect(wrapper.text()).toContain('8 步')
    expect(wrapper.text()).toContain('1 待运行')
    expect(wrapper.text()).toContain('运行变量')
    expect(wrapper.text()).toContain('AI 助手')
  })

  it('starts the queue from the run button', async () => {
    const { wrapper, runner } = mountPanel()
    const runButton = wrapper.findAll('button').find((button) => button.text().includes('运行队列'))
    expect(runButton).toBeTruthy()
    await runButton!.trigger('click')
    expect(runner.startQueue).toHaveBeenCalledTimes(1)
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
})