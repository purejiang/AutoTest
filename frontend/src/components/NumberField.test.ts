import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { defineComponent } from 'vue'

import NumberField from './NumberField.vue'

const formItemStub = { template: '<div class="fi"><slot name="label" /><slot /></div>' }

const InputNumberStub = defineComponent({
  name: 'ElInputNumber',
  props: {
    modelValue: { type: Number, default: null },
    size: String,
    controlsPosition: String,
    min: Number,
    max: Number,
    step: Number,
    placeholder: String,
    disabled: Boolean,
  },
  emits: ['update:modelValue'],
  template: '<div class="fake-number"><slot name="prefix" /></div>',
})

const helpStub = {
  name: 'HelpTip',
  props: { text: String },
  template: '<span class="fake-help">{{ text }}</span>',
}

function mountField(props: Record<string, unknown> = {}, slots: Record<string, string> = {}) {
  return mount(NumberField, {
    props: { modelValue: null, ...props },
    slots,
    global: {
      stubs: { 'el-form-item': formItemStub, 'el-input-number': InputNumberStub, HelpTip: helpStub },
    },
  })
}

describe('NumberField', () => {
  it('把 min/max/step/prefix/placeholder/disabled 透传给 el-input-number', () => {
    const wrapper = mountField({
      modelValue: 8000,
      min: 100,
      max: 600000,
      step: 100,
      prefix: 'ms',
      placeholder: '默认 8000',
      disabled: true,
    })
    const input = wrapper.findComponent(InputNumberStub)
    expect(input.props('min')).toBe(100)
    expect(input.props('max')).toBe(600000)
    expect(input.props('step')).toBe(100)
    expect(input.props('modelValue')).toBe(8000)
    expect(input.props('size')).toBe('small')
    expect(input.props('controlsPosition')).toBe('right')
    expect(input.props('placeholder')).toBe('默认 8000')
    expect(input.props('disabled')).toBe(true)
    expect(wrapper.find('.fake-number').text()).toContain('ms')
  })

  it('默认宽度 100%，可用 width 覆盖', () => {
    const defaultStyle = mountField().find('.fake-number').attributes('style')
    expect(defaultStyle).toContain('width: 100%')
    const customStyle = mountField({ width: '120px' }).find('.fake-number').attributes('style')
    expect(customStyle).toContain('width: 120px')
  })

  it('清空（null）回退为 null，不变成 0', async () => {
    const wrapper = mountField({ modelValue: 5 })
    await wrapper.findComponent(InputNumberStub).vm.$emit('update:modelValue', null)
    expect(wrapper.emitted('update:modelValue')).toEqual([[null]])
  })

  it('清空（undefined）同样回退为 null', async () => {
    const wrapper = mountField({ modelValue: 5 })
    await wrapper.findComponent(InputNumberStub).vm.$emit('update:modelValue', undefined)
    expect(wrapper.emitted('update:modelValue')).toEqual([[null]])
  })

  it('指定 emptyValue 时清空回退到 emptyValue', async () => {
    const wrapper = mountField({ modelValue: 5, emptyValue: 0 })
    await wrapper.findComponent(InputNumberStub).vm.$emit('update:modelValue', null)
    expect(wrapper.emitted('update:modelValue')).toEqual([[0]])
  })

  it('正常输入原样 emit', async () => {
    const wrapper = mountField({ modelValue: 5 })
    await wrapper.findComponent(InputNumberStub).vm.$emit('update:modelValue', 42)
    expect(wrapper.emitted('update:modelValue')).toEqual([[42]])
  })

  it('渲染 label / required / help / hint', () => {
    const wrapper = mountField({
      modelValue: null,
      label: '节点超时 (ms)',
      help: '默认继承脚本设置',
      required: true,
      hint: '只计单次动作',
    })
    expect(wrapper.find('.fi').text()).toContain('节点超时 (ms)')
    expect(wrapper.find('.param-required').text()).toBe('*')
    expect(wrapper.find('.fake-help').text()).toBe('默认继承脚本设置')
    expect(wrapper.find('.param-hint').text()).toBe('只计单次动作')
  })

  it('支持 hint 插槽透传', () => {
    const wrapper = mountField({ modelValue: null }, { hint: '<span class="custom-hint">动态说明</span>' })
    expect(wrapper.find('.custom-hint').text()).toBe('动态说明')
  })
})
