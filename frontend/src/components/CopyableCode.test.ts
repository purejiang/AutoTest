import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import CopyableCode from './CopyableCode.vue'
import CopyButton from './CopyButton.vue'

const LONG = 'node-0123456789abcdef0123456789abcdef'

function mountCode(props: Record<string, unknown> = {}) {
  return mount(CopyableCode, { props: { value: LONG, ...props } })
}

describe('CopyableCode', () => {
  it('默认显示完整值、title 保留完整值、等宽', () => {
    const wrapper = mountCode()
    const code = wrapper.find('code')
    expect(code.text()).toBe(LONG)
    expect(code.attributes('title')).toBe(LONG)
    expect(code.classes()).toContain('mono')
  })

  it('display 截断展示，title 仍是完整值', () => {
    const wrapper = mountCode({ display: 'node-…cdef' })
    expect(wrapper.find('code').text()).toBe('node-…cdef')
    expect(wrapper.find('code').attributes('title')).toBe(LONG)
  })

  it('mono=false 时不加等宽类', () => {
    expect(mountCode({ mono: false }).find('code').classes()).not.toContain('mono')
  })

  it('alwaysShowButton 控制复制按钮显隐（默认 hover/focus 才显示）', () => {
    const hoverOnly = mountCode().find('button.copy-btn')
    expect(hoverOnly.classes()).toContain('copyable-code-btn')
    expect(hoverOnly.classes()).not.toContain('always-show')

    const always = mountCode({ alwaysShowButton: true }).find('button.copy-btn')
    expect(always.classes()).toContain('always-show')
  })

  it('复制按钮收到完整值而不是截断文本', () => {
    const wrapper = mountCode({ display: 'node-…cdef' })
    expect(wrapper.findComponent(CopyButton).props('value')).toBe(LONG)
  })
})
