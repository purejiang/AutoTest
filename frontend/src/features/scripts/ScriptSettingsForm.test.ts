import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { ScriptData } from '@/types/api'

import { normalizeDraft } from './nodeDefaults'
import ScriptSettingsForm from './ScriptSettingsForm.vue'

// 全局采集开关默认状态：logcat / 抓包关闭；设备状态（v0.5.0）接口未返回时按默认开启处理。
const settingsMock = vi.hoisted(() => ({
  effective: {} as Record<string, unknown>,
}))
const DEFAULT_EFFECTIVE: Record<string, unknown> = {
  'capture.logcat_auto_attach': false,
  'capture.network.enabled': false,
}

vi.mock('@/api/settings', () => ({
  useSettings: () => ({
    data: {
      value: {
        effective: settingsMock.effective,
      },
    },
  }),
}))

beforeEach(() => {
  settingsMock.effective = { ...DEFAULT_EFFECTIVE }
})

const passthrough = { template: '<div><slot /></div>' }
const formItemStub = {
  name: 'ElFormItem',
  props: { label: { type: String, default: '' } },
  template:
    '<div class="fake-form-item"><span v-if="label" class="fake-label">{{ label }}</span><slot /></div>',
}
const routerLinkStub = { template: '<a class="router-link"><slot /></a>' }
const switchStub = {
  name: 'ElSwitch',
  props: {
    disabled: { type: Boolean, default: false },
    modelValue: { type: Boolean, default: false },
  },
  emits: ['update:modelValue'],
  template:
    '<button class="fake-switch" :data-disabled="String(disabled)" :data-checked="String(Boolean(modelValue))" @click="$emit(\'update:modelValue\', !modelValue)" />',
}

const selectStub = {
  name: 'ElSelect',
  inheritAttrs: false,
  props: {
    modelValue: { type: String, default: '' },
    disabled: { type: Boolean, default: false },
  },
  emits: ['update:modelValue'],
  template:
    `<select class="fake-select" v-bind="$attrs" :value="modelValue" :disabled="disabled" @change="$emit('update:modelValue', $event.target.value)"><slot /></select>`,
}
const optionStub = {
  props: ['value', 'label'],
  template: '<option :value="value">{{ label }}</option>',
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
        'el-form-item': formItemStub,
        'el-input': true,
        'el-input-number': true,
        'el-select': selectStub,
        'el-option': optionStub,
        'el-switch': switchStub,
        KeyValueEditor: true,
        RouterLink: routerLinkStub,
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

describe('ScriptSettingsForm 采集三态开关', () => {
  it('默认跟随设置：开关显示系统默认有效值，右侧带「系统默认」tag，子选项按有效值启用', () => {
    const wrapper = mountForm(normalizeDraft({ steps: [] }))
    const logcat = wrapper.find('[data-test="capture-logcat"]')
    expect(logcat.attributes('data-checked')).toBe('false')
    expect(logcat.attributes('data-disabled')).toBe('false')
    expect(wrapper.find('[data-test="capture-logcat-default"]').text()).toBe('系统默认')
    // logcat follow 且系统默认关 -> 范围置灰
    expect(wrapper.find('[data-test="capture-logcat-scope"]').attributes('disabled')).toBeDefined()

    const device = wrapper.find('[data-test="capture-device-state"]')
    expect(device.attributes('data-checked')).toBe('true')
    expect(wrapper.find('[data-test="capture-device-state-default"]').text()).toBe('系统默认')
    expect(wrapper.text()).toContain('本次运行采样应用内存、网络、电量与温度')
  })

  it('点开关写显式 on/off，显式态出现「恢复默认」并可回到 follow', async () => {
    const wrapper = mountForm(normalizeDraft({ steps: [] }))
    await wrapper.find('[data-test="capture-device-state"]').trigger('click')
    let change = wrapper.emitted('change')?.at(-1)?.[0] as ScriptData | undefined
    expect(change?.settings.device_state).toBe('off')

    const off = mountForm(normalizeDraft({ steps: [] }))
    await off.find('[data-test="capture-logcat"]').trigger('click')
    change = off.emitted('change')?.at(-1)?.[0] as ScriptData | undefined
    expect(change?.settings.logcat).toBe('on')

    const explicit = mountForm(
      normalizeDraft({
        steps: [],
        settings: { device_state: 'off' } as unknown as ScriptData['settings'],
      }),
    )
    expect(explicit.find('[data-test="capture-device-state"]').attributes('data-checked')).toBe('false')
    expect(explicit.find('[data-test="capture-device-state-default"]').exists()).toBe(false)
    await explicit.find('[data-test="capture-device-state-restore"]').trigger('click')
    change = explicit.emitted('change')?.at(-1)?.[0] as ScriptData | undefined
    expect(change?.settings.device_state).toBe('follow')
  })

  it('旧布尔按显式 on/off 显示；全局关闭时 follow 开关显示关但可点开覆盖', async () => {
    settingsMock.effective = {
      ...DEFAULT_EFFECTIVE,
      'capture.device_state.enabled': false,
      'capture.network.mode': 'http',
    }
    const legacy = mountForm(
      normalizeDraft({
        steps: [],
        settings: { device_state: true } as unknown as ScriptData['settings'],
      }),
    )
    expect(legacy.find('[data-test="capture-device-state"]').attributes('data-checked')).toBe('true')

    const follow = mountForm(normalizeDraft({ steps: [] }))
    expect(follow.find('[data-test="capture-device-state"]').attributes('data-checked')).toBe('false')
    await follow.find('[data-test="capture-device-state"]').trigger('click')
    const change = follow.emitted('change')?.at(-1)?.[0] as ScriptData | undefined
    expect(change?.settings.device_state).toBe('on')
    expect(follow.find('[data-test="capture-network"]').attributes('data-disabled')).toBe('true')
    expect(follow.text()).toContain('当前抓包模式非 domain')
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
      } as unknown as ScriptData['settings'],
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
      } as unknown as ScriptData['settings'],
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
