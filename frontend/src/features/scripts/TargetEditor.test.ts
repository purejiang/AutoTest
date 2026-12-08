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
