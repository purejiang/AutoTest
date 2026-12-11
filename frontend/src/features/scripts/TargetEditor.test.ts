import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { Target } from '@/types/api'

import TargetEditor from './TargetEditor.vue'

const numberStub = {
  props: ['modelValue', 'min', 'max', 'disabled'],
  emits: ['update:modelValue'],
  template:
    '<input class="num" :value="modelValue" @input="$emit(\'update:modelValue\', Number($event.target.value))" />',
}
const passthrough = { template: '<div><slot /></div>' }
const buttonStub = {
  props: ['disabled', 'size', 'icon'],
  template: '<button><slot /></button>',
}

function mountEditor(value: Target) {
  return mount(TargetEditor, {
    props: { value },
    global: {
      stubs: {
        'el-switch': passthrough,
        'el-select': passthrough,
        'el-option': passthrough,
        'el-input-number': numberStub,
        'el-button': buttonStub,
        VariableField: passthrough,
        TargetPickerDialog: passthrough,
      },
    },
  })
}

describe('TargetEditor source screen', () => {
  it('keeps source_screen when editing point x/y', async () => {
    const wrapper = mountEditor({ by: 'point', x: 10, y: 20, source_screen: [540, 1200] })
    const inputs = wrapper.findAll('input.num')
    expect(inputs).toHaveLength(2)
    await inputs[0]!.setValue('30')

    const emitted = wrapper.emitted('update:value')?.[0]?.[0] as Target
    expect(emitted).toMatchObject({ by: 'point', x: 30, y: 20, source_screen: [540, 1200] })
  })

  it('shows the recorded source resolution hint', () => {
    const wrapper = mountEditor({ by: 'point', x: 10, y: 20, source_screen: [540, 1200] })
    expect(wrapper.find('.target-source-hint').text()).toContain('540×1200')
  })

  it('does not show the hint for element targets', () => {
    const wrapper = mountEditor({ by: 'text', value: '登录', index: 0 })
    expect(wrapper.find('.target-source-hint').exists()).toBe(false)
  })
})

describe('TargetEditor 定位方式切换', () => {
  it('允许两种定位方式时，头部右上角渲染「元素定位 / 坐标定位」切换', () => {
    const wrapper = mountEditor({ by: 'text', value: '登录', index: 0 })
    const head = wrapper.find('.target-head')
    expect(head.exists()).toBe(true)
    expect(head.find('.target-head-label').text()).toBe('定位方式')
    const tabs = head.findAll('.app-tabs__tab')
    expect(tabs.map((tab) => tab.text())).toEqual(['元素定位', '坐标定位'])
    expect(tabs[0]!.classes()).toContain('active')
  })

  it('自定义 label 与必填星号显示在头部', () => {
    const wrapper = mount(TargetEditor, {
      props: { value: { by: 'text', value: '登录', index: 0 }, label: '起点（from）', required: true },
      global: {
        stubs: {
          'el-switch': passthrough,
          'el-select': passthrough,
          'el-option': passthrough,
          'el-input-number': numberStub,
          'el-button': buttonStub,
          VariableField: passthrough,
          TargetPickerDialog: passthrough,
        },
      },
    })
    expect(wrapper.find('.target-head-label').text()).toContain('起点（from）')
    expect(wrapper.find('.target-head .target-required').exists()).toBe(true)
  })

  it('切到坐标定位会保留元素定位值并补上坐标', async () => {
    const wrapper = mountEditor({ by: 'text', value: '登录', index: 2 })
    await wrapper.findAll('.app-tabs__tab')[1]!.trigger('click')
    const emitted = wrapper.emitted('update:value')?.[0]?.[0] as Target
    expect(emitted).toMatchObject({ by: 'point', value: '登录', index: 2, x: 0, y: 0 })
  })

  it('allowPoint=false 且传 label 时保留标签行、但不显示切换（等待元素/断言）', () => {
    const wrapper = mount(TargetEditor, {
      props: {
        value: { by: 'text', value: '首页', index: 0 },
        allowPoint: false,
        label: '等待目标',
        required: true,
      },
      global: {
        stubs: {
          'el-switch': passthrough,
          'el-select': passthrough,
          'el-option': passthrough,
          'el-input-number': numberStub,
          'el-button': buttonStub,
          VariableField: passthrough,
          TargetPickerDialog: passthrough,
        },
      },
    })
    expect(wrapper.find('.target-head-label').text()).toContain('等待目标')
    expect(wrapper.find('.target-head .target-required').exists()).toBe(true)
    expect(wrapper.find('.app-tabs').exists()).toBe(false)
    expect(wrapper.find('.target-value').exists()).toBe(true)
  })

  it('allowPoint=false 时只有元素定位、无头部与切换', () => {
    const wrapper = mount(TargetEditor, {
      props: { value: { by: 'text', value: '登录', index: 0 }, allowPoint: false },
      global: {
        stubs: {
          'el-switch': passthrough,
          'el-select': passthrough,
          'el-option': passthrough,
          'el-input-number': numberStub,
          'el-button': buttonStub,
          VariableField: passthrough,
          TargetPickerDialog: passthrough,
        },
      },
    })
    expect(wrapper.find('.target-head').exists()).toBe(false)
    expect(wrapper.find('.app-tabs').exists()).toBe(false)
    expect(wrapper.find('.target-value').exists()).toBe(true)
  })
})
