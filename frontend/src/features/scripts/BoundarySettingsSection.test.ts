import { mount, type VueWrapper } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { BoundarySettings } from '@/types/api'

import BoundarySettingsSection from './BoundarySettingsSection.vue'
import { DEFAULT_BOUNDARY_SETTINGS } from './lib/boundary'

const paramStub = {
  props: ['label', 'required', 'help'],
  template: '<div class="param-stub" :data-label="label"><span>{{ label }}</span><slot /></div>',
}
const numberStub = {
  name: 'NumberField',
  props: ['modelValue', 'label'],
  emits: ['update:modelValue'],
  template: '<div class="num-stub" :data-label="label" :data-value="String(modelValue)" />',
}
const noticeStub = {
  name: 'Notice',
  props: ['title', 'severity'],
  template: '<div class="notice-stub" :data-title="title"><strong>{{ title }}</strong><slot /></div>',
}
const selectStub = {
  name: 'ElSelect',
  props: ['modelValue', 'multiple'],
  emits: ['update:modelValue'],
  template: '<div class="fake-select"><slot /></div>',
}
const optionStub = {
  name: 'ElOption',
  props: ['label', 'value'],
  template: '<span class="fake-option" :data-value="value">{{ label }}</span>',
}
const inputStub = {
  name: 'ElInput',
  props: ['modelValue'],
  emits: ['update:modelValue'],
  template: '<div class="fake-input" :data-value="String(modelValue)" />',
}

function mountSection(value: BoundarySettings) {
  return mount(BoundarySettingsSection, {
    props: { modelValue: value },
    global: {
      stubs: {
        ParamField: paramStub,
        NumberField: numberStub,
        Notice: noticeStub,
        'el-select': selectStub,
        'el-option': optionStub,
        'el-input': inputStub,
      },
    },
  })
}

function emittedValues(wrapper: ReturnType<typeof mountSection>): BoundarySettings[] {
  return (wrapper.emitted('update:modelValue') ?? []).map((args) => args[0] as BoundarySettings)
}

function byTest(wrapper: VueWrapper, testId: string): VueWrapper {
  return wrapper.findComponent(`[data-test="${testId}"]`) as unknown as VueWrapper
}

describe('BoundarySettingsSection', () => {
  it('默认 off：不显示允许包/规则，显示模式选择', () => {
    const wrapper = mountSection(DEFAULT_BOUNDARY_SETTINGS)
    expect(wrapper.text()).not.toContain('允许在前台的应用包名')
    expect(wrapper.text()).not.toContain('显式弹窗规则')
    expect(wrapper.findAllComponents({ name: 'ElSelect' })).toHaveLength(1)
  })

  it('auto 且无规则时提示越界将直接终止；可切换模式/允许包/添加规则', async () => {
    const wrapper = mountSection({
      mode: 'auto',
      allowed_packages: ['com.example.game'],
      max_handled_per_run: 10,
      rules: [],
    })
    expect(wrapper.find('[data-test="boundary-no-rules-notice"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('越界将直接终止')
    expect(wrapper.text()).toContain('允许在前台的应用包名')

    const modeSelect = byTest(wrapper, 'boundary-mode')
    modeSelect.vm.$emit('update:modelValue', 'strict')
    expect(emittedValues(wrapper)[0]?.mode).toBe('strict')

    const selects = wrapper.findAllComponents({ name: 'ElSelect' })
    selects[1]!.vm.$emit('update:modelValue', ['com.example.game', 'com.android.settings'])
    expect(emittedValues(wrapper).at(-1)?.allowed_packages).toEqual([
      'com.example.game',
      'com.android.settings',
    ])

    await wrapper.find('[data-test="boundary-add-rule"]').trigger('click')
    const added = emittedValues(wrapper).at(-1)
    expect(added?.rules).toHaveLength(1)
    expect(added?.rules[0]?.id).toBe('rule-1')
  })

  it('strict 配置了规则时提示规则不生效', () => {
    const wrapper = mountSection({
      mode: 'strict',
      allowed_packages: ['com.example.game'],
      max_handled_per_run: 10,
      rules: [
        {
          id: 'r1',
          when_package: ['com.android.permissioncontroller'],
          when_text_any: ['发送通知'],
          dismiss: { type: 'key', key: 'back' },
          max_per_run: 1,
        },
      ],
    })
    expect(wrapper.text()).toContain('strict 模式忽略规则')
  })

  it('规则编辑：应用内规则缺文本提示、动作切换、目标编辑、增删排序', async () => {
    const wrapper = mountSection({
      mode: 'auto',
      allowed_packages: ['com.example.game'],
      max_handled_per_run: 5,
      rules: [
        {
          id: 'game-notice',
          when_package: ['com.example.game'],
          when_text_any: [],
          dismiss: { type: 'click', target: { by: 'text', value: '关闭' } },
          max_per_run: 1,
        },
        {
          id: 'permission',
          when_package: ['com.android.permissioncontroller'],
          when_text_any: ['发送通知'],
          dismiss: { type: 'click', target: { by: 'text', value: '允许' } },
          max_per_run: 1,
        },
      ],
    })
    expect(wrapper.find('[data-test="boundary-rule-text-required"]').exists()).toBe(true)

    const dismissSelect = byTest(wrapper, 'boundary-rule-dismiss-type')
    expect(dismissSelect.exists()).toBe(true)
    dismissSelect.vm.$emit('update:modelValue', 'key')
    expect(emittedValues(wrapper).at(-1)?.rules[0]?.dismiss).toEqual({ type: 'key', key: 'back' })

    const targetValue = byTest(wrapper, 'boundary-rule-target-value')
    expect(targetValue.exists()).toBe(true)
    targetValue.vm.$emit('update:modelValue', '确定')
    expect(emittedValues(wrapper).at(-1)?.rules[0]?.dismiss).toEqual({
      type: 'click',
      target: { by: 'text', value: '确定' },
    })

    const idInput = byTest(wrapper, 'boundary-rule-id')
    idInput.vm.$emit('update:modelValue', 'renamed')
    expect(emittedValues(wrapper).at(-1)?.rules[0]?.id).toBe('renamed')

    const rule1Down = wrapper.findAll('[data-test="boundary-rule-down"]')[0]!
    await rule1Down.trigger('click')
    expect(emittedValues(wrapper).at(-1)?.rules.map((rule) => rule.id)).toEqual([
      'permission',
      'game-notice',
    ])

    await wrapper.findAll('[data-test="boundary-rule-remove"]')[0]!.trigger('click')
    expect(emittedValues(wrapper).at(-1)?.rules.map((rule) => rule.id)).toEqual(['permission'])

    // 基本必填提示：规则 id 为空
    const missing = mountSection({
      mode: 'auto',
      allowed_packages: [],
      max_handled_per_run: 10,
      rules: [
        {
          id: '',
          when_package: [],
          when_text_any: [],
          dismiss: { type: 'click', target: { by: 'text', value: '' } },
          max_per_run: 1,
        },
      ],
    })
    expect(missing.find('[data-test="boundary-rule-missing"]').exists()).toBe(true)
  })

  it('修改总次数上限会发出新值', () => {
    const wrapper = mountSection({
      mode: 'auto',
      allowed_packages: ['com.example.game'],
      max_handled_per_run: 10,
      rules: [],
    })
    const maxField = byTest(wrapper, 'boundary-max-handled')
    expect(maxField.exists()).toBe(true)
    maxField.vm.$emit('update:modelValue', 7)
    expect(emittedValues(wrapper).at(-1)?.max_handled_per_run).toBe(7)
  })
})
