import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { Retry } from '@/types/api'

import RetryField from './RetryField.vue'

const passthrough = { template: '<div><slot name="label" /><slot /></div>' }
const switchStub = {
  name: 'ElSwitch',
  props: { modelValue: { type: Boolean, default: false }, disabled: { type: Boolean, default: false } },
  emits: ['update:modelValue'],
  template:
    '<button class="fake-switch" :data-on="String(modelValue)" @click="$emit(\'update:modelValue\', !modelValue)" />',
}
const numberStub = {
  name: 'ElInputNumber',
  props: { modelValue: { type: Number, default: null }, min: Number, max: Number },
  emits: ['update:modelValue'],
  template:
    '<input class="fake-number" :value="modelValue" @input="$emit(\'update:modelValue\', Number($event.target.value))" />',
}
const buttonStub = {
  name: 'ElButton',
  template: '<button class="fake-button" @click="$emit(\'click\')"><slot /></button>',
}

const NODE_TEST_IDS = {
  switch: 'node-retry',
  count: 'retry-count',
  interval: 'retry-interval',
  restore: 'retry-restore',
}

function mountField(props: Record<string, unknown>) {
  return mount(RetryField, {
    props: { value: null, testIds: NODE_TEST_IDS, ...props },
    global: {
      stubs: {
        'el-form-item': passthrough,
        'el-switch': switchStub,
        'el-input-number': numberStub,
        'el-button': buttonStub,
        HelpTip: true,
      },
    },
  })
}

describe('RetryField 节点模式', () => {
  it('继承脚本默认：开关开、显示次数/间隔与弱化状态文案', () => {
    const wrapper = mountField({ value: null, fallbackRetry: { count: 1, interval_ms: 1000 } })
    expect(wrapper.find('[data-test="node-retry"]').attributes('data-on')).toBe('true')
    expect(wrapper.find('[data-test="retry-count"]').attributes('value')).toBe('1')
    expect(wrapper.find('[data-test="retry-interval"]').attributes('value')).toBe('1000')
    expect(wrapper.find('.retry-state').text()).toBe('继承脚本默认')
    expect(wrapper.text()).toContain('额外次数，1 = 最多 2 次')
  })

  it('关闭继承重试时发出显式 count 0', async () => {
    const wrapper = mountField({ value: null, fallbackRetry: { count: 1, interval_ms: 1000 } })
    await wrapper.find('[data-test="node-retry"]').trigger('click')
    const emitted = wrapper.emitted('update:value')?.[0]?.[0] as Retry
    expect(emitted).toEqual({ count: 0, interval_ms: 1000 })
  })

  it('显式关闭时显示已覆盖并可恢复继承', async () => {
    const wrapper = mountField({
      value: { count: 0, interval_ms: 1000 },
      fallbackRetry: { count: 2, interval_ms: 500 },
      canRestore: true,
    })
    expect(wrapper.find('[data-test="node-retry"]').attributes('data-on')).toBe('false')
    expect(wrapper.find('.retry-state').text()).toBe('已覆盖：不重试')

    await wrapper.find('[data-test="retry-restore"]').trigger('click')
    expect(wrapper.emitted('restore')?.length ?? 0).toBeGreaterThan(0)
  })

  it('修改次数/间隔时以 fallback 物化自定义值', async () => {
    const wrapper = mountField({ value: null, fallbackRetry: { count: 1, interval_ms: 1000 } })
    await wrapper.find('[data-test="retry-count"]').setValue('3')
    const emitted = wrapper.emitted('update:value')?.[0]?.[0] as Retry
    expect(emitted).toEqual({ count: 3, interval_ms: 1000 })
  })
})

describe('RetryField 脚本模式', () => {
  it('脚本默认重试：显示次数/间隔，关闭时发 null', async () => {
    const wrapper = mountField({ mode: 'script', value: { count: 2, interval_ms: 500 }, testIds: { switch: 'script-retry' } })
    expect(wrapper.find('[data-test="script-retry"]').attributes('data-on')).toBe('true')
    expect(wrapper.text()).toContain('节点未单独配置时继承此值')

    await wrapper.find('[data-test="script-retry"]').trigger('click')
    expect(wrapper.emitted('update:value')?.[0]?.[0]).toBeNull()
  })

  it('脚本模式没有继承/自定义状态标签与恢复按钮', () => {
    const wrapper = mountField({ mode: 'script', value: { count: 1, interval_ms: 1000 }, testIds: { switch: 'script-retry' } })
    expect(wrapper.find('.retry-state').exists()).toBe(false)
    expect(wrapper.find('[data-test="retry-restore"]').exists()).toBe(false)
  })
})
