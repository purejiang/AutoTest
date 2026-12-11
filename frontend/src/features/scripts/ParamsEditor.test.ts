import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/api/projects', async () => {
  const { ref } = await import('vue')
  return { useProjects: () => ({ data: ref([]) }) }
})

vi.mock('@/api/scripts', async () => {
  const { ref } = await import('vue')
  return {
    useScripts: () => ({ data: ref({ items: [] }), isLoading: ref(false) }),
    useScript: () => ({
      data: ref({
        data: {
          variables: { name: 'x', account: '{{root.account}}' },
          settings: {
            retry: null,
            default_delay_before_ms: 0,
            default_delay_after_ms: 0,
            on_fail: 'abort',
            screenshot_on_fail: true,
            default_timeout_ms: 8000,
          },
          steps: [
            {
              id: 'c1',
              name: '点击',
              type: 'click',
              params: { target: { by: 'text', value: '{{missing}}' } },
            },
          ],
        },
      }),
      isLoading: ref(false),
    }),
  }
})

import type { NodeType } from '@/types/api'

import ParamsEditor from './ParamsEditor.vue'

const passthrough = { template: '<div><slot /></div>' }

describe('ParamsEditor 子脚本配置说明', () => {
  it('展示显式传参规则、未声明变量提醒和子脚本自身默认', () => {
    const wrapper = mount(ParamsEditor, {
      props: { type: 'sub_script', params: { script_id: 'child', variables: {} } },
      global: {
        stubs: {
          'el-form-item': passthrough,
          'el-select': true,
          'el-option': true,
          'el-option-group': true,
          'el-input': true,
          'el-input-number': true,
          'el-radio-group': true,
          'el-radio': true,
          'el-switch': true,
          'el-checkbox': true,
          'el-tooltip': true,
          'el-button': true,
          KeyValueEditor: true,
          HelpTip: true,
          Notice: true,
          VariableField: true,
          TargetEditor: true,
        },
      },
    })

    const text = wrapper.text()
    // 长规则已收进分区标题旁的 HelpTip（NodeForm 渲染）；这里只保留一句可见规则与可操作的警告。
    expect(text).toContain('子脚本不继承父脚本变量，只接收这里显式传入的值')
    expect(text).toContain('子脚本用到但未声明：missing')
    expect(text).toContain('子脚本默认值引用了父脚本/根变量：root.account')
    expect(wrapper.find('.help-tip').exists()).toBe(false)
  })
})

const elementOnlyPassthrough = { template: '<div><slot name="label" /><slot /></div>' }
const elementOnlyButton = { template: '<button><slot /></button>' }

function mountParams(type: NodeType, params: Record<string, unknown>) {
  return mount(ParamsEditor, {
    props: { type, params },
    global: {
      stubs: {
        'el-form-item': elementOnlyPassthrough,
        'el-select': true,
        'el-option': true,
        'el-input': true,
        'el-input-number': true,
        'el-radio-group': true,
        'el-radio': true,
        'el-radio-button': true,
        'el-switch': true,
        'el-button': elementOnlyButton,
        HelpTip: true,
        VariableField: elementOnlyPassthrough,
        TargetPickerDialog: elementOnlyPassthrough,
      },
    },
  })
}

describe('ParamsEditor 只允许元素定位的字段', () => {
  it('等待元素（wait until）没有坐标定位切换，只显示等待目标标签', () => {
    const wrapper = mountParams('wait', {
      mode: 'until',
      target: { by: 'text', value: '首页', index: 0 },
      state: 'visible',
      timeout_ms: 5000,
      interval_ms: 350,
    })
    expect(wrapper.findAll('.app-tabs')).toHaveLength(0)
    expect(wrapper.find('.target-head-label').text()).toContain('等待目标')
  })

  it('目标类断言（exists）没有坐标定位切换', () => {
    const wrapper = mountParams('assert', {
      kind: 'exists',
      target: { by: 'text', value: '登录', index: 0 },
    })
    expect(wrapper.findAll('.app-tabs')).toHaveLength(0)
    expect(wrapper.find('.target-head-label').text()).toContain('断言目标')
  })

  it('点击 / 长按仍保留元素与坐标切换', () => {
    const wrapper = mountParams('click', { target: { by: 'text', value: '登录', index: 0 } })
    expect(wrapper.findAll('.app-tabs').length).toBeGreaterThan(0)
  })
})
