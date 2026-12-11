import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { Target } from '@/types/api'

import ElementLocator from './ElementLocator.vue'

const selectStub = {
  props: ['modelValue', 'disabled'],
  emits: ['update:modelValue'],
  template: `<div class="select" :data-value="modelValue" :data-disabled="String(disabled)">
    <slot />
    <button class="select-resource" type="button" @click="$emit('update:modelValue', 'resource_id')">
      资源 ID
    </button>
  </div>`,
}

const optionStub = {
  props: ['value', 'label'],
  template: '<div class="option" :data-value="value">{{ label }}</div>',
}

const variableFieldStub = {
  props: ['modelValue', 'placeholder', 'disabled'],
  emits: ['update:modelValue'],
  template: `<input
    class="value-input"
    :value="modelValue"
    :placeholder="placeholder"
    :data-disabled="String(disabled)"
    @input="$emit('update:modelValue', $event.target.value)"
  />`,
}

const numberStub = {
  props: ['modelValue', 'min', 'disabled'],
  emits: ['update:modelValue'],
  template: `<div class="num-wrap" :data-disabled="String(disabled)">
    <span class="num-prefix"><slot name="prefix" /></span>
    <input
      class="num"
      :value="modelValue"
      @input="$emit('update:modelValue', $event.target.value === '' ? null : Number($event.target.value))"
    />
  </div>`,
}

function mountLocator(value: Target, disabled = false) {
  return mount(ElementLocator, {
    props: { value, disabled },
    global: {
      stubs: {
        'el-select': selectStub,
        'el-option': optionStub,
        'el-input-number': numberStub,
        VariableField: variableFieldStub,
      },
    },
  })
}

describe('ElementLocator', () => {
  it('渲染 6 个元素属性选项（不含坐标），序号前缀为 #、默认 0', () => {
    const wrapper = mountLocator({ by: 'text', value: '', index: 0 })
    expect(wrapper.classes()).toContain('target-row')
    expect(wrapper.find('.select').attributes('data-value')).toBe('text')
    expect(wrapper.findAll('.option').map((option) => option.text())).toEqual([
      'text（文本）',
      'text_contains（文本包含）',
      'resource_id（资源 ID）',
      'content_desc（内容描述）',
      'class_name（类名）',
      'xpath（XPath 表达式）',
    ])
    expect(wrapper.findAll('.option').map((option) => option.attributes('data-value'))).not.toContain('point')
    expect(wrapper.find('.num-prefix').text()).toBe('#')
    expect((wrapper.find('input.num').element as HTMLInputElement).value).toBe('0')
  })

  it('placeholder 按 by 区分（沿用 TargetEditor 文案）', () => {
    const byClass = mountLocator({ by: 'class_name', value: '' })
    expect(byClass.find('.value-input').attributes('placeholder')).toBe('android.widget.Button')

    const byText = mountLocator({ by: 'text', value: '' })
    expect(byText.find('.value-input').attributes('placeholder')).toBe('文本，例如：登录')

    const byResource = mountLocator({ by: 'resource_id', value: '' })
    expect(byResource.find('.value-input').attributes('placeholder')).toBe(
      'login_button（本地 ID），或 android:id/button1',
    )
  })

  it('改 by：value 置空、index 归 0，并去掉 source_screen', async () => {
    const wrapper = mountLocator({ by: 'text', value: '登录', index: 2, source_screen: [1080, 2400] })
    await wrapper.find('.select-resource').trigger('click')
    expect(wrapper.emitted('update:value')?.[0]?.[0]).toEqual({ by: 'resource_id', value: '', index: 0 })
  })

  it('改定位值：保留 by/index', async () => {
    const wrapper = mountLocator({ by: 'text', value: '', index: 3 })
    await wrapper.find('.value-input').setValue('登录')
    expect(wrapper.emitted('update:value')?.[0]?.[0]).toEqual({ by: 'text', value: '登录', index: 3 })
  })

  it('改序号：保留 by/value，清空回 0', async () => {
    const wrapper = mountLocator({ by: 'xpath', value: '//node', index: 0 })
    await wrapper.find('input.num').setValue('5')
    expect(wrapper.emitted('update:value')?.[0]?.[0]).toEqual({ by: 'xpath', value: '//node', index: 5 })

    await wrapper.find('input.num').setValue('')
    expect(wrapper.emitted('update:value')?.[1]?.[0]).toMatchObject({
      by: 'xpath',
      value: '//node',
      index: 0,
    })
  })

  it('disabled 默认 false，传入后透传所有控件', () => {
    expect(mountLocator({ by: 'text', value: '' }).find('.select').attributes('data-disabled')).toBe('false')
    expect(mountLocator({ by: 'text', value: '' }).find('.num-wrap').attributes('data-disabled')).toBe(
      'false',
    )

    const disabled = mountLocator({ by: 'text', value: '' }, true)
    expect(disabled.find('.select').attributes('data-disabled')).toBe('true')
    expect(disabled.find('.num-wrap').attributes('data-disabled')).toBe('true')
    expect(disabled.find('.value-input').attributes('data-disabled')).toBe('true')
  })
})
