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
    expect(text).toContain('子脚本只接收这里显式传入的变量')
    expect(text).toContain('子脚本用到但未声明：missing')
    expect(text).toContain('子脚本默认值引用了父脚本/根变量：root.account')
    expect(text).toContain('子脚本自身默认')
    expect(text).toContain('重试关')
    expect(text).toContain('本节点的重试/停顿/超时/失败策略作用于整段子脚本')
  })
})
