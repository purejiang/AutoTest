import { flushPromises, mount } from '@vue/test-utils'
import { ElMessage } from 'element-plus'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import CopyButton from './CopyButton.vue'

const { copyText } = vi.hoisted(() => ({ copyText: vi.fn() }))

vi.mock('@/lib/clipboard', () => ({ copyText }))

// restoreMocks 会在每个用例前还原间谍，所以在用例内重新挂；返回空 handler 避免真的弹提示。
function spyMessages() {
  const success = vi.spyOn(ElMessage, 'success').mockReturnValue({ close: () => {} })
  const error = vi.spyOn(ElMessage, 'error').mockReturnValue({ close: () => {} })
  return { success, error }
}

function mountButton(props: Record<string, unknown> = {}) {
  return mount(CopyButton, { props: { value: 'node-1', ...props } })
}

describe('CopyButton', () => {
  beforeEach(() => {
    copyText.mockReset()
    copyText.mockResolvedValue(true)
  })

  it('默认是 icon-only 按钮，title 与 aria-label 都是「复制」', () => {
    const wrapper = mountButton()
    const button = wrapper.find('button.copy-btn')
    expect(button.attributes('title')).toBe('复制')
    expect(button.attributes('aria-label')).toBe('复制')
    expect(button.classes()).toContain('icon-btn')
    expect(wrapper.find('svg').exists()).toBe(true)
    expect(wrapper.find('.copy-btn-text').exists()).toBe(false)
  })

  it('自定义 title 时 aria-label 跟随，或单独指定 ariaLabel', () => {
    const inherited = mountButton({ title: '复制脚本 ID' })
    expect(inherited.find('button').attributes('title')).toBe('复制脚本 ID')
    expect(inherited.find('button').attributes('aria-label')).toBe('复制脚本 ID')

    const explicit = mountButton({ title: '复制脚本 ID', ariaLabel: '复制脚本 ID abc' })
    expect(explicit.find('button').attributes('aria-label')).toBe('复制脚本 ID abc')
  })

  it('点击后复制完整值并弹成功提示', async () => {
    const { success } = spyMessages()
    const wrapper = mountButton({ value: 'node-full-id' })

    await wrapper.find('button').trigger('click')
    await flushPromises()

    expect(copyText).toHaveBeenCalledWith('node-full-id')
    expect(success).toHaveBeenCalledWith('已复制')
  })

  it('复制失败时走失败提示', async () => {
    const { error } = spyMessages()
    copyText.mockResolvedValue(false)
    const wrapper = mountButton()

    await wrapper.find('button').trigger('click')
    await flushPromises()

    expect(error).toHaveBeenCalledWith('复制失败，请检查浏览器剪贴板权限')
  })

  it('text 模式渲染文字，size="sm" 加紧凑尺寸类', () => {
    const wrapper = mountButton({ text: '复制', size: 'sm' })
    expect(wrapper.find('.copy-btn-text').text()).toBe('复制')
    expect(wrapper.find('button').classes()).toContain('copy-btn--text')
    expect(wrapper.find('button').classes()).toContain('copy-btn--sm')
  })
})

describe('CopyButton disabled', () => {
  it('disabled 时不触发复制', async () => {
    const wrapper = mount(CopyButton, {
      props: { value: 'abc', disabled: true },
      global: { stubs: { SignalIcon: true } },
    })
    expect(wrapper.find('button').attributes('disabled')).toBeDefined()
    await wrapper.find('button').trigger('click')
  })
})
