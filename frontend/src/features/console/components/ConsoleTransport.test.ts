import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { computed, ref } from 'vue'

import type { ConsoleRunner } from '../composables/useQueueRunner'
import { CONSOLE_RUNNER_KEY } from '../lib/consoleContext'
import ConsoleTransport from './ConsoleTransport.vue'

interface MountOptions {
  paused?: boolean
  /** 运行中且未暂停：控制条可见、暂停可用。 */
  locked?: boolean
  active?: boolean
  advancing?: boolean
}

function mountTransport(options: MountOptions = {}) {
  const paused = ref(options.paused ?? false)
  const locked = computed(() => options.locked ?? !paused.value)
  const active = ref(options.active ?? true)
  const starting = ref(false)
  const advancing = ref(options.advancing ?? false)
  const monitorVisible = ref(true)
  const runner = {
    currentStepLabel: computed(() => '第 1 / 2 节点'),
    currentStepName: computed(() => '打开登录页'),
    elapsedMs: ref(61_000),
    active,
    paused,
    starting,
    advancing,
    locked,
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
    const wrapper = mountTransport({ paused: true })
    expect(wrapper.find('.ttop').text()).toContain('01:01.000')
    expect(wrapper.find('.tmeta').text()).toContain('第 1 / 2 节点')
    expect(wrapper.find('.tmeta').text()).toContain('打开登录页')
  })

  it('renders the same two-row transport while running', () => {
    const wrapper = mountTransport()
    expect(wrapper.find('.ttop').exists()).toBe(true)
    expect(wrapper.find('.tmeta').exists()).toBe(true)
  })

  it('stays visible during queue handoff and keeps stop available', () => {
    const wrapper = mountTransport({ active: false, advancing: true, locked: true })
    expect(wrapper.find('.console-transport').exists()).toBe(true)
    expect(wrapper.find('.tprogress').text()).toBe('准备下一个脚本…')
    expect(wrapper.find('.tstep').text()).toBe('队列衔接中')
    expect(wrapper.find('button[title="暂停运行"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('button[title="停止运行"]').attributes('disabled')).toBeUndefined()
  })

  it('hides the transport once the run is terminal', () => {
    const wrapper = mountTransport({ active: false, advancing: false, locked: false })
    expect(wrapper.find('.console-transport').exists()).toBe(false)
  })
})
