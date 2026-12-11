import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import ParamField from './ParamField.vue'

const passthrough = { template: '<div class="fi"><slot name="label" /><slot /></div>' }

function mountField(props: Record<string, unknown> = {}, slots: Record<string, string> = {}) {
  return mount(ParamField, {
    props,
    slots: { default: '<input class="control" />', ...slots },
    global: { stubs: { 'el-form-item': passthrough, HelpTip: true } },
  })
}

describe('ParamField', () => {
  it('渲染标签、必填星号与一行 hint', () => {
    const wrapper = mountField({ label: '节点超时 (ms)', required: true, hint: '只计单次动作' })
    expect(wrapper.find('.fi').text()).toContain('节点超时 (ms)')
    expect(wrapper.find('.param-required').text()).toBe('*')
    expect(wrapper.find('.param-hint').text()).toBe('只计单次动作')
    expect(wrapper.find('.control').exists()).toBe(true)
  })

  it('full 时给 el-form-item 加跨列类名', () => {
    const wrapper = mountField({ label: '目标', full: true })
    expect(wrapper.find('.fi').classes()).toContain('full')
  })

  it('没有 hint 时不渲染说明行', () => {
    const wrapper = mountField({ label: '间隔' })
    expect(wrapper.find('.param-hint').exists()).toBe(false)
  })

  it('支持 hint 插槽覆盖静态说明', () => {
    const wrapper = mountField({ label: '间隔' }, { hint: '<span class="custom-hint">动态</span>' })
    expect(wrapper.find('.custom-hint').text()).toBe('动态')
  })
})
