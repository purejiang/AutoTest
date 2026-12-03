import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import KeyValueEditor from './KeyValueEditor.vue'

const inputStub = {
  name: 'ElInput',
  props: ['modelValue'],
  emits: ['update:modelValue'],
  template: '<input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
}

const buttonStub = {
  name: 'ElButton',
  template: '<button><slot /></button>',
}

const switchStub = {
  name: 'ElSwitch',
  props: ['modelValue', 'size'],
  emits: ['update:modelValue'],
  template:
    '<button class="switch" :data-on="String(modelValue)" @click="$emit(\'update:modelValue\', !modelValue)"><slot /></button>',
}

function mountEditor(extra: Record<string, unknown> = {}) {
  return mount(KeyValueEditor, {
    props: {
      value: { greeting: 'override' },
      presetKeys: ['greeting'],
      presetDefaults: { greeting: 'child-default' },
      allowAdd: false,
      ...extra,
    },
    global: { stubs: { 'el-input': inputStub, 'el-button': buttonStub, 'el-switch': switchStub } },
  })
}

describe('KeyValueEditor 变量覆盖', () => {
  it('emptyMeansUnset：清空输入即删除覆盖，回退子脚本默认', async () => {
    const wrapper = mountEditor({ emptyMeansUnset: true })
    await wrapper.find('input').setValue('')
    expect(wrapper.emitted('update:value')?.at(-1)?.[0]).toEqual({})
  })

  it('默认模式保留空字符串（脚本变量允许声明空默认）', async () => {
    const wrapper = mountEditor()
    await wrapper.find('input').setValue('')
    expect(wrapper.emitted('update:value')?.at(-1)?.[0]).toEqual({ greeting: '' })
  })

  it('必填模式用 change 一次回传 value + requiredKeys', async () => {
    const wrapper = mountEditor({ requiredKeys: [] })
    const toggle = wrapper.find('.switch')
    expect(toggle.attributes('data-on')).toBe('false')
    await toggle.trigger('click')
    expect(wrapper.emitted('change')?.at(-1)?.[0]).toEqual({ greeting: 'override' })
    expect(wrapper.emitted('change')?.at(-1)?.[1]).toEqual(['greeting'])
    expect(wrapper.emitted('update:value')).toBeUndefined()
  })

  it('必填变量改名时同步更新 requiredKeys', async () => {
    const wrapper = mountEditor({ requiredKeys: ['greeting'], presetKeys: [] })
    await wrapper.find('input').setValue('account')
    expect(wrapper.emitted('change')?.at(-1)?.[0]).toEqual({ account: 'override' })
    expect(wrapper.emitted('change')?.at(-1)?.[1]).toEqual(['account'])
  })

  it('variableSources 去掉当前 key 并传给值输入框', () => {
    const variableFieldStub = {
      props: ['variables', 'sourceLabel'],
      template:
        '<span class="vf" :data-vars="Object.keys(variables || {}).sort().join(\',\')" :data-label="sourceLabel" />',
    }
    const wrapper = mount(KeyValueEditor, {
      props: {
        value: { greeting: 'override' },
        variablePicker: true,
        variableSources: () => ({ greeting: 'self', other: 'x' }),
        sourceLabel: '根变量 / 脚本变量',
      },
      global: {
        stubs: {
          'el-input': inputStub,
          'el-button': buttonStub,
          'el-switch': switchStub,
          VariableField: variableFieldStub,
        },
      },
    })

    const field = wrapper.find('.vf')
    expect(field.attributes('data-vars')).toBe('other')
    expect(field.attributes('data-label')).toBe('根变量 / 脚本变量')
  })
})
