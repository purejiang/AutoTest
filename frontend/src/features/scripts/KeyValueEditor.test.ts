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

function mountEditor(extra: Record<string, unknown> = {}) {
  return mount(KeyValueEditor, {
    props: {
      value: { greeting: 'override' },
      presetKeys: ['greeting'],
      presetDefaults: { greeting: 'child-default' },
      allowAdd: false,
      ...extra,
    },
    global: { stubs: { 'el-input': inputStub, 'el-button': buttonStub } },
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
})
