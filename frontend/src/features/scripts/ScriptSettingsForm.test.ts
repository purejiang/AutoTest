import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import type { ScriptData } from '@/types/api'

import { normalizeDraft } from './nodeDefaults'
import ScriptSettingsForm from './ScriptSettingsForm.vue'

// 全局采集开关都关闭：脚本里的两个采集开关必须置灰。
vi.mock('@/api/settings', () => ({
  useSettings: () => ({
    data: {
      value: {
        effective: {
          'capture.logcat_auto_attach': false,
          'capture.network.enabled': false,
        },
      },
    },
  }),
}))

const passthrough = { template: '<div><slot /></div>' }
const switchStub = {
  name: 'ElSwitch',
  props: { disabled: { type: Boolean, default: false } },
  template: '<button class="fake-switch" :data-disabled="String(disabled)" />',
}

function mountForm(
  data: ScriptData,
  options: { props?: Record<string, unknown>; stubs?: Record<string, unknown> } = {},
) {
  return mount(ScriptSettingsForm, {
    props: { data, ...(options.props ?? {}) },
    global: {
      stubs: {
        'el-form': passthrough,
        'el-form-item': passthrough,
        'el-input': true,
        'el-input-number': true,
        'el-select': true,
        'el-option': true,
        'el-switch': switchStub,
        KeyValueEditor: true,
        RouterLink: true,
        HelpTip: { props: ['text'], template: '<span class="help-tip" :data-text="text" />' },
        ...(options.stubs ?? {}),
      },
    },
  })
}

/** 所有 HelpTip 的文案拼起来（长说明现在只在这些地方）。 */
function helpText(wrapper: ReturnType<typeof mountForm>): string {
  return wrapper
    .findAll('.help-tip')
    .map((node) => node.attributes('data-text') ?? '')
    .join('\n')
}

describe('ScriptSettingsForm 采集开关', () => {
  it('全局关闭时 logcat / 抓包开关置灰，其它开关不受影响', () => {
    const wrapper = mountForm(normalizeDraft({ steps: [] }))

    expect(wrapper.findAll('.fake-switch')).toHaveLength(5)  // 失败截图 + 逐节点截图各一个
    expect(wrapper.find('[data-test="capture-logcat"]').attributes('data-disabled')).toBe('true')
    expect(wrapper.find('[data-test="capture-network"]').attributes('data-disabled')).toBe('true')
    expect(wrapper.find('[data-test="script-screenshot"]').attributes('data-disabled')).toBe('false')
    expect(wrapper.find('[data-test="script-retry"]').attributes('data-disabled')).toBe('false')
    // 作用域说明已收进「执行默认值」旁的 HelpTip
    expect(helpText(wrapper)).toContain('不会继承这里的默认')
  })
})

describe('ScriptSettingsForm 固定参数表与根变量', () => {
  it('开启变量选择器、展示固定参数表说明，并提示不存在的根变量引用', () => {
    const data = normalizeDraft({
      steps: [],
      variables: { account: '{{root.account}}' },
      required_variables: ['account'],
    })
    const kvStub = {
      props: {
        variablePicker: { type: Boolean, default: false },
        sourceLabel: { type: String, default: '' },
        requiredKeys: { type: Array, default: () => [] },
      },
      template:
        '<div class="kv" :data-picker="String(variablePicker)" :data-label="sourceLabel" :data-required="requiredKeys.join(\',\')" />',
    }
    const noticeStub = {
      props: ['title'],
      template: '<div class="notice">{{ title }}<slot /></div>',
    }
    const wrapper = mountForm(data, {
      props: { rootVariables: {} },
      stubs: { KeyValueEditor: kvStub, Notice: noticeStub },
    })

    expect(wrapper.find('.kv').attributes('data-picker')).toBe('true')
    expect(wrapper.find('.kv').attributes('data-label')).toBe('根变量 / 脚本变量')
    expect(wrapper.find('.kv').attributes('data-required')).toBe('account')
    expect(helpText(wrapper)).toContain('固定参数表')
    expect(helpText(wrapper)).toContain('必填')
    expect(wrapper.text()).toContain('引用了不存在的变量')
    expect(wrapper.text()).toContain('root.account')
  })
})

describe('ScriptSettingsForm 失败处理默认值', () => {
  it('默认重试/失败策略变化会出现在流程摘要里', () => {
    const data = normalizeDraft({
      steps: [],
      settings: {
        retry: { count: 1, interval_ms: 1000 },
        on_fail: 'continue',
        screenshot_on_fail: true,
      } as ScriptData['settings'],
    })
    const wrapper = mountForm(data)

    const flow = wrapper.find('.failure-flow').text()
    expect(flow).toContain('重试 1 次（最多尝试 2 次，间隔 1000 ms）')
    expect(flow).toContain('继续下一步')
    expect(flow).toContain('保存失败截图')
    expect(wrapper.text()).toContain('节点未单独配置时继承此值')
  })
})

describe('ScriptSettingsForm 运行边界', () => {
  it('读取脚本 boundary 并透传修改（旧脚本缺省不显示为已开启）', async () => {
    const boundaryStub = {
      name: 'BoundarySettingsSection',
      props: ['modelValue'],
      emits: ['update:modelValue'],
      template: '<div class="boundary-stub" :data-mode="modelValue.mode" :data-rules="modelValue.rules.length" />',
    }
    const data = normalizeDraft({
      steps: [],
      settings: {
        boundary: {
          mode: 'auto',
          allowed_packages: ['com.example.game'],
          max_handled_per_run: 10,
          rules: [
            {
              id: 'r1',
              when_package: ['com.android.permissioncontroller'],
              when_text_any: ['发送通知'],
              dismiss: { type: 'click', target: { by: 'text', value: '允许' } },
              max_per_run: 1,
            },
          ],
        },
      } as ScriptData['settings'],
    })
    const wrapper = mountForm(data, { stubs: { BoundarySettingsSection: boundaryStub } })
    const section = wrapper.findComponent({ name: 'BoundarySettingsSection' })
    expect(section.attributes('data-mode')).toBe('auto')
    expect(section.attributes('data-rules')).toBe('1')

    const nextBoundary = {
      mode: 'strict' as const,
      allowed_packages: ['com.example.game'],
      max_handled_per_run: 3,
      rules: [],
    }
    section.vm.$emit('update:modelValue', nextBoundary)
    const changed = wrapper.emitted('change')?.at(-1)?.[0] as ScriptData | undefined
    expect(changed?.settings.boundary).toEqual(nextBoundary)

    // 旧脚本缺 boundary：显示 off，不主动写入
    const oldData = normalizeDraft({ steps: [] })
    const oldWrapper = mountForm(oldData, { stubs: { BoundarySettingsSection: boundaryStub } })
    const oldSection = oldWrapper.findComponent({ name: 'BoundarySettingsSection' })
    expect(oldSection.attributes('data-mode')).toBe('off')
    expect(oldWrapper.emitted('change')).toBeUndefined()
  })
})
