import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import RunParamsDialog from './RunParamsDialog.vue'

const dialogStub = {
  props: ['modelValue'],
  emits: ['update:modelValue'],
  template: '<div><slot /><slot name="footer" /></div>',
}

const inputStub = {
  props: ['modelValue'],
  emits: ['update:modelValue'],
  template: '<input :value="modelValue" />',
}

const buttonStub = {
  props: ['disabled', 'loading', 'text', 'type', 'size'],
  emits: ['click'],
  template: '<button :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
}

const variableFieldStub = {
  props: ['modelValue', 'variables', 'sourceLabel', 'size', 'placeholder'],
  template:
    '<span class="vf">{{ modelValue }}<span class="vf-vars">{{ Object.keys(variables || {}).join(",") }}</span></span>',
}

const passthrough = { template: '<div><slot /></div>' }

const noticeStub = {
  props: ['title'],
  template: '<div><div class="notice-title">{{ title }}</div><slot /></div>',
}

function mountDialog(props: Record<string, unknown>) {
  return mount(RunParamsDialog, {
    props: {
      open: true,
      script: null,
      ...props,
    },
    global: {
      stubs: {
        'el-dialog': dialogStub,
        'el-input': inputStub,
        'el-button': buttonStub,
        'el-popover': passthrough,
        Notice: noticeStub,
        VariableField: variableFieldStub,
      },
    },
  })
}

describe('RunParamsDialog 固定参数表', () => {
  it('只列脚本声明变量，并把根变量传给值选择器', () => {
    const wrapper = mountDialog({
      script: {
        id: 'script-1',
        name: '测试脚本',
        data: {
          variables: { account: '{{root.account}}', pkg: 'com.example' },
          steps: [],
        },
      },
      rootVariables: { 'root.account': 'alice' },
    })

    const names = wrapper.findAll('.param-name').map((item) => item.text())
    expect(names).toEqual(['account', 'pkg'])
    expect(wrapper.text()).not.toContain('JSON 视图')
    // 根变量不是参数行，但会作为可引用来源传给每一行的输入框。
    expect(wrapper.find('.vf-vars').text()).toContain('root.account')
    // 解析后的实际运行值预览。
    expect(wrapper.text()).toContain('account')
    expect(wrapper.text()).toContain('alice')
  })

  it('未声明步骤变量时提示并禁用开始', () => {
    const wrapper = mountDialog({
      script: {
        id: 'script-2',
        name: '缺声明',
        data: {
          variables: { value: '' },
          steps: [{ id: 's1', params: { text: '{{missing}}' } }],
        },
      },
    })

    expect(wrapper.text()).toContain('missing')
    const start = wrapper.findAll('button').find((item) => item.text().includes('开始运行'))
    expect(start?.attributes('disabled')).toBeDefined()
  })

  it('必填参数为空时提示并禁用开始', () => {
    const wrapper = mountDialog({
      script: {
        id: 'script-required',
        name: '必填',
        data: {
          variables: { account: '', password: 'x' },
          required_variables: ['account'],
          steps: [],
        },
      },
    })

    expect(wrapper.text()).toContain('必填参数不能为空')
    expect(wrapper.text()).toContain('account')
    expect(wrapper.text()).toContain('必填')
    const start = wrapper.findAll('button').find((item) => item.text().includes('开始运行'))
    expect(start?.attributes('disabled')).toBeDefined()
  })

  it('必填参数有值后允许开始', () => {
    const wrapper = mountDialog({
      script: {
        id: 'script-required-ok',
        name: '必填',
        data: {
          variables: { account: 'alice' },
          required_variables: ['account'],
          steps: [],
        },
      },
    })

    expect(wrapper.text()).not.toContain('必填参数不能为空')
    const start = wrapper.findAll('button').find((item) => item.text().includes('开始运行'))
    expect(start?.attributes('disabled')).toBeUndefined()
  })

  it('循环引用提示并禁用开始', () => {
    const wrapper = mountDialog({
      script: {
        id: 'script-3',
        name: '循环',
        data: { variables: { name: '{{name}}' }, steps: [] },
      },
    })

    expect(wrapper.text()).toContain('name → name')
    const start = wrapper.findAll('button').find((item) => item.text().includes('开始运行'))
    expect(start?.attributes('disabled')).toBeDefined()
  })

  it('开始运行默认只发送空覆盖（参数名固定，不能临时加变量）', async () => {
    const wrapper = mountDialog({
      script: {
        id: 'script-4',
        name: '默认值',
        data: { variables: { account: 'alice' }, steps: [] },
      },
    })

    const start = wrapper.findAll('button').find((item) => item.text().includes('开始运行'))
    await start?.trigger('click')
    expect(wrapper.emitted('start')?.[0]).toEqual([{}])
  })
})
