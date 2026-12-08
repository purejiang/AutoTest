import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { computed, ref } from 'vue'

import type { ConsoleRunner } from '../composables/useQueueRunner'
import { CONSOLE_RUNNER_KEY } from '../lib/consoleContext'
import ConsoleTransport from './ConsoleTransport.vue'

function mountTransport(pausedValue: boolean) {
  const paused = ref(pausedValue)
  const active = ref(true)
  const starting = ref(false)
  const monitorVisible = ref(true)
  const runner = {
    currentStepLabel: computed(() => '第 1 / 2 节点'),
    currentStepName: computed(() => '打开登录页'),
    elapsedMs: ref(61_000),
    active,
    paused,
    starting,
    monitorVisible,
    pause: vi.fn(),
    resume: vi.fn(),
    stop: vi.fn(),
  } as unknown as ConsoleRunner
  return mount(ConsoleTransport, {
    global: { provide: { [CONSOLE_RUNNER_KEY as symbol]: runner } },
  })
}

describe('ConsoleTransport', () => {
  it('puts controls on the first row and progress/node on the second', () => {
    const wrapper = mountTransport(true)
    expect(wrapper.find('.ttop').text()).toContain('01:01.000')
    expect(wrapper.find('.tmeta').text()).toContain('第 1 / 2 节点')
    expect(wrapper.find('.tmeta').text()).toContain('打开登录页')
  })

  it('renders the same two-row transport while running', () => {
    const wrapper = mountTransport(false)
    expect(wrapper.find('.ttop').exists()).toBe(true)
    expect(wrapper.find('.tmeta').exists()).toBe(true)
  })
})
