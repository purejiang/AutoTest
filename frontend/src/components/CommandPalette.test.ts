import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import CommandPalette from './CommandPalette.vue'

const mocks = vi.hoisted(() => ({ push: vi.fn() }))

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: mocks.push }),
}))

vi.mock('@/api/scripts', async () => {
  const { ref } = await import('vue')
  return {
    useScripts: () => ({
      data: ref({
        items: [{ id: 's1', name: '登录冒烟', step_count: 8, data: { steps: [{ id: 'n1' }] } }],
        total: 1,
      }),
      isFetching: ref(false),
      isError: ref(false),
    }),
  }
})

function mountPalette(options: { attachTo?: HTMLElement } = {}) {
  return mount(CommandPalette, {
    props: { open: true },
    global: { stubs: { teleport: true } },
    ...(options.attachTo ? { attachTo: options.attachTo } : {}),
  })
}

describe('CommandPalette', () => {
  beforeEach(() => {
    mocks.push.mockReset()
  })

  it('opens with a focused search input and the fixed commands', async () => {
    // 焦点只在真实挂载到 document 时才成立（happy-dom 行为与浏览器一致）。
    const wrapper = mountPalette({ attachTo: document.body })
    const input = wrapper.find('input')
    expect(input.exists()).toBe(true)
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('控制台')
    expect(wrapper.text()).toContain('切换浅色 / 深色')
    await nextTick()
    expect(document.activeElement).toBe(input.element)
    wrapper.unmount()
  })

  it('moves with arrow keys and opens the selected page with enter', async () => {
    const wrapper = mountPalette()
    const input = wrapper.find('input')
    await input.trigger('keydown', { key: 'ArrowDown' })
    await input.trigger('keydown', { key: 'Enter' })
    expect(mocks.push).toHaveBeenCalledWith('/scripts')
    expect(wrapper.emitted('update:open')?.[0]).toEqual([false])
  })

  it('filters commands as the user types', async () => {
    const wrapper = mountPalette()
    await wrapper.find('input').setValue('设置')
    expect(wrapper.text()).toContain('设置')
    expect(wrapper.text()).not.toContain('录制草稿')
    await wrapper.find('input').trigger('keydown', { key: 'Enter' })
    expect(mocks.push).toHaveBeenCalledWith('/settings')
  })

  it('closes on escape', async () => {
    const wrapper = mountPalette()
    await wrapper.find('input').trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('update:open')?.[0]).toEqual([false])
  })

  it('shows an empty state when nothing matches', async () => {
    const wrapper = mountPalette()
    await wrapper.find('input').setValue('zzz-not-found')
    expect(wrapper.text()).toContain('没有匹配的命令')
  })

  it('hides cached script results after the query is cleared', async () => {
    vi.useFakeTimers()
    try {
      const wrapper = mountPalette()
      const input = wrapper.find('input')
      await input.setValue('登录')
      vi.advanceTimersByTime(300)
      await nextTick()
      expect(wrapper.text()).toContain('登录冒烟')
      await input.setValue('')
      await nextTick()
      expect(wrapper.text()).not.toContain('登录冒烟')
    } finally {
      vi.useRealTimers()
    }
  })

  it('searches scripts after the debounce and opens the editor', async () => {
    vi.useFakeTimers()
    try {
      const wrapper = mountPalette()
      await wrapper.find('input').setValue('登录')
      vi.advanceTimersByTime(300)
      await nextTick()
      const scriptOption = wrapper.findAll('[role="option"]').find((item) => item.text().includes('登录冒烟'))
      expect(scriptOption).toBeTruthy()
      await scriptOption!.trigger('click')
      expect(mocks.push).toHaveBeenCalledWith('/scripts/s1')
    } finally {
      vi.useRealTimers()
    }
  })
})
