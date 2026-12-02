import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import RunParamsDialog from './RunParamsDialog.vue'

const slotStub = {
  template: '<div><slot name="reference" /><slot name="suffix" /><slot /></div>',
}

const inputStub = {
  props: ['modelValue'],
  emits: ['update:modelValue'],
  template:
    '<div class="input-stub"><input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" /><slot name="suffix" /></div>',
}

const script = {
  id: 'script-1',
  name: '测试脚本',
  data: {
    variables: { full: '{{base}}/x' },
    steps: [],
  },
}

describe('RunParamsDialog 变量引用', () => {
  it('把被引用的全局变量一起带入，并渲染变量选择器', () => {
    const wrapper = mount(RunParamsDialog, {
      props: {
        open: true,
        script: script as never,
        globalVariables: { base: 'alice' },
      },
      global: {
        stubs: {
          'el-dialog': slotStub,
          'el-input': inputStub,
          'el-button': slotStub,
          'el-popover': slotStub,
          Notice: slotStub,
        },
      },
    })

    const text = wrapper.text()
    expect(text).toContain('full')
    expect(text).toContain('base')
    expect(text).toContain('引用其他参数')
    expect(wrapper.findAll('.var-trigger').length).toBeGreaterThan(0)
  })
})

describe('RunParamsDialog 变量循环', () => {
  it('warns when a value references itself', () => {
    const wrapper = mount(RunParamsDialog, {
      props: {
        open: true,
        script: { id: 'script-2', name: '循环', data: { variables: { name: '' }, steps: [] } } as never,
        globalVariables: { name: '{{name}}' },
      },
      global: {
        stubs: {
          'el-dialog': slotStub,
          'el-input': inputStub,
          'el-button': slotStub,
          'el-popover': slotStub,
          Notice: slotStub,
        },
      },
    })

    expect(wrapper.text()).toContain('name → name')
    expect(wrapper.text()).toContain('变量值不能引用自己')
  })
})

describe('RunParamsDialog 全局参数可见性', () => {
  it('shows a global variable even when the script neither declares nor uses it', () => {
    const wrapper = mount(RunParamsDialog, {
      props: {
        open: true,
        script: { id: 'script-3', name: '无全局引用', data: { variables: { value: '' }, steps: [] } } as never,
        globalVariables: { base: 'alice' },
      },
      global: {
        stubs: {
          'el-dialog': slotStub,
          'el-input': inputStub,
          'el-button': slotStub,
          'el-popover': slotStub,
          Notice: slotStub,
        },
      },
    })

    expect(wrapper.text()).toContain('base')
  })
})
