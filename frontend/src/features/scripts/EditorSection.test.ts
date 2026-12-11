import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import EditorSection from './EditorSection.vue'

const helpStub = { props: ['text'], template: '<span class="help-tip" :data-text="text" />' }

function mountSection(props: Record<string, unknown> = {}, slots: Record<string, string> = {}) {
  return mount(EditorSection, {
    props: { title: '超时与停顿', ...props },
    slots: { default: '<p class="body-content">字段</p>', ...slots },
    global: { stubs: { HelpTip: helpStub } },
  })
}

describe('EditorSection', () => {
  it('渲染标题、HelpTip、计数与正文', () => {
    const wrapper = mountSection({ help: '长说明', count: '3 个' })
    expect(wrapper.find('.editor-section-title').text()).toContain('超时与停顿')
    expect(wrapper.find('.help-tip').attributes('data-text')).toBe('长说明')
    expect(wrapper.find('.section-count').text()).toBe('3 个')
    expect(wrapper.find('.body-content').text()).toBe('字段')
    expect(wrapper.find('.section-toggle').exists()).toBe(false)
  })

  it('可折叠：收起时正文隐藏、点击头部 emit update:open', async () => {
    const wrapper = mountSection({ title: '变量', collapsible: true, open: true })
    expect(wrapper.find('.editor-section-body').attributes('style') ?? '').not.toContain('display: none')
    expect(wrapper.find('.section-toggle').attributes('aria-expanded')).toBe('true')

    await wrapper.find('.section-toggle').trigger('click')
    expect(wrapper.emitted('update:open')?.[0]).toEqual([false])
  })

  it('open=false 时正文不显示，但仍渲染 actions 摘要', () => {
    const wrapper = mountSection(
      { title: '备注', collapsible: true, open: false },
      { actions: '<span class="summary">无备注</span>' },
    )
    expect(wrapper.find('.editor-section-body').attributes('style')).toContain('display: none')
    expect(wrapper.find('.summary').text()).toBe('无备注')
    expect(wrapper.find('.section-toggle').attributes('aria-expanded')).toBe('false')
  })

  it('非折叠分区不显示 chevron', () => {
    const wrapper = mountSection()
    expect(wrapper.find('.section-toggle').exists()).toBe(false)
    expect(wrapper.find('.editor-section-body').attributes('style') ?? '').not.toContain('display: none')
  })
})
