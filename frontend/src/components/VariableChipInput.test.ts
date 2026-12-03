import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import VariableChipInput from './VariableChipInput.vue'

async function mountInput(props: Record<string, unknown> = {}) {
  const wrapper = mount(VariableChipInput, {
    props: { modelValue: 'nice {{A}}', variables: { A: 'great' }, ...props },
    attachTo: document.body,
  })
  await wrapper.vm.$nextTick()
  return wrapper
}

describe('VariableChipInput 引用标签', () => {
  it('把 {{A}} 渲染成标签并保留普通文字', async () => {
    const wrapper = await mountInput()
    expect(wrapper.find('.var-chip').exists()).toBe(true)
    expect(wrapper.find('.var-chip-name').text()).toBe('A')
    expect(wrapper.text()).toContain('nice')
    wrapper.unmount()
  })

  it('点击标签的 × 删除引用并保留两侧文字', async () => {
    const wrapper = await mountInput()
    await wrapper.find('.var-chip-remove').trigger('click')
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toBe('nice ')
    wrapper.unmount()
  })

  it('未知变量标记为警告', async () => {
    const wrapper = await mountInput({ variables: {} })
    expect(wrapper.find('.var-chip').classes()).toContain('is-missing')
    wrapper.unmount()
  })

  it('insertVariable 在光标处插入 token', async () => {
    const wrapper = await mountInput({ modelValue: 'hi ' })
    ;(wrapper.vm as unknown as { insertVariable: (name: string) => void }).insertVariable('B')
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toBe('hi {{B}}')
    wrapper.unmount()
  })
})
