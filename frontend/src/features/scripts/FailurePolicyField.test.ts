import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { OnFail, StepNode } from '@/types/api'

import { createStep } from './nodeDefaults'
import FailurePolicyField from './FailurePolicyField.vue'

const passthrough = { template: '<div><slot name="label" /><slot /></div>' }
const selectStub = {
  name: 'ElSelect',
  props: { modelValue: { type: String, default: '' } },
  emits: ['update:modelValue'],
  template: '<div class="fake-select"><slot /></div>',
}
const optionStub = {
  name: 'ElOption',
  props: { label: String, value: String },
  template: '<span class="fake-option" :data-value="value">{{ label }}</span>',
}

function mountField(props: Record<string, unknown>) {
  return mount(FailurePolicyField, {
    props: { value: null, ...props },
    global: {
      stubs: {
        'el-form-item': passthrough,
        'el-select': selectStub,
        'el-option': optionStub,
        HelpTip: true,
      },
    },
  })
}

function labelOf(wrapper: ReturnType<typeof mountField>, value: string): string {
  const option = wrapper.find(`.fake-option[data-value="${value}"]`)
  return option.exists() ? option.text() : ''
}

const steps: StepNode[] = [createStep('click', []), createStep('wait', ['s1'])]

describe('FailurePolicyField', () => {
  it('节点模式：首项是继承脚本默认，并包含 goto', () => {
    const wrapper = mountField({
      value: null,
      steps,
      allowInherit: true,
      allowGoto: true,
      defaultAction: 'continue',
    })
    expect(wrapper.find('.fake-option[data-value="none"]').text()).toContain('继承脚本默认（继续下一步）')
    expect(labelOf(wrapper, 'abort')).toBe('abort（中止整个运行）')
    expect(labelOf(wrapper, 'goto')).toBe('goto（跳转到节点，高级）')
  })

  it('脚本模式：没有继承项与 goto', () => {
    const wrapper = mountField({ value: { action: 'abort' }, allowInherit: false, allowGoto: false })
    expect(wrapper.find('.fake-option[data-value="none"]').exists()).toBe(false)
    expect(wrapper.find('.fake-option[data-value="goto"]').exists()).toBe(false)
  })

  it('选择 goto 时带默认目标节点；跳过时发 null', async () => {
    const wrapper = mountField({ value: { action: 'abort' }, steps, allowInherit: true, allowGoto: true })
    const [first] = wrapper.findAllComponents({ name: 'ElSelect' })
    first!.vm.$emit('update:modelValue', 'goto')
    expect(wrapper.emitted('update:value')?.[0]?.[0]).toEqual({ action: 'goto', target_id: steps[0]!.id })

    first!.vm.$emit('update:modelValue', 'none')
    expect(wrapper.emitted('update:value')?.[1]?.[0]).toBeNull()
  })

  it('goto 时显示「步骤 N · 名称」目标下拉与一行说明', () => {
    const wrapper = mountField({
      value: { action: 'goto', target_id: steps[1]!.id },
      steps,
      allowInherit: true,
      allowGoto: true,
    })
    expect(wrapper.findAllComponents({ name: 'ElSelect' })).toHaveLength(2)
    expect(wrapper.find('[data-test="goto-target"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('重入会重置后续重试计数')
  })
})
