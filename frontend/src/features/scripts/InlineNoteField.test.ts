import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import InlineNoteField from './InlineNoteField.vue'

function mountNote(props: Record<string, unknown> = {}) {
  return mount(InlineNoteField, {
    props: { modelValue: '', ...props },
    global: { stubs: { SignalIcon: true } },
  })
}

describe('InlineNoteField', () => {
  it('空值显示「暂无～」，只读展示，不出现输入框', () => {
    const wrapper = mountNote()
    expect(wrapper.find('.note-text').text()).toBe('暂无～')
    expect(wrapper.find('textarea').exists()).toBe(false)
    expect(wrapper.find('.note-edit').exists()).toBe(true)
  })

  it('有值时直接显示文字，并保留全文 title', () => {
    const wrapper = mountNote({ modelValue: '等首页出现后再输入账号' })
    expect(wrapper.find('.note-text').text()).toBe('等首页出现后再输入账号')
    expect(wrapper.find('.note-text').attributes('title')).toBe('等首页出现后再输入账号')
    expect(wrapper.find('.inline-note').classes()).not.toContain('is-empty')
  })

  it('点编辑按钮进入编辑态，Enter 提交并 trim', async () => {
    const wrapper = mountNote()
    await wrapper.find('.note-edit').trigger('click')

    const textarea = wrapper.find('textarea')
    expect(textarea.exists()).toBe(true)
    await textarea.setValue('  等首页出现  ')
    await textarea.trigger('keydown', { key: 'Enter' })

    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['等首页出现'])
    expect(wrapper.find('textarea').exists()).toBe(false)
  })

  it('Esc 取消编辑且不提交', async () => {
    const wrapper = mountNote({ modelValue: '旧备注' })
    await wrapper.find('.note-edit').trigger('click')
    await wrapper.find('textarea').setValue('新备注')
    await wrapper.find('textarea').trigger('keydown', { key: 'Escape' })

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    expect(wrapper.find('.note-text').text()).toBe('旧备注')
  })

  it('失焦提交；值没变时不 emit', async () => {
    const wrapper = mountNote({ modelValue: '旧备注' })
    await wrapper.find('.note-edit').trigger('click')
    await wrapper.find('textarea').trigger('blur')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()

    await wrapper.find('.note-edit').trigger('click')
    await wrapper.find('textarea').setValue('新备注')
    await wrapper.find('textarea').trigger('blur')
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual(['新备注'])
  })

  it('disabled 时不能进入编辑态', async () => {
    const wrapper = mountNote({ disabled: true })
    expect(wrapper.find('.note-edit').attributes('disabled')).toBeDefined()
    await wrapper.find('.note-edit').trigger('click')
    expect(wrapper.find('textarea').exists()).toBe(false)
  })
})
