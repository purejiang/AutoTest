import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { Target } from '@/types/api'

import CoordLocator from './CoordLocator.vue'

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

function mountCoord(value: Target, disabled = false) {
  return mount(CoordLocator, {
    props: { value, disabled },
    global: { stubs: { 'el-input-number': numberStub } },
  })
}

describe('CoordLocator', () => {
  it('渲染 X / Y 两个坐标输入，沿用 target-row + target-coord', () => {
    const wrapper = mountCoord({ by: 'point', x: 10, y: 20 })
    expect(wrapper.classes()).toContain('target-row')
    expect(wrapper.findAll('.target-coord')).toHaveLength(2)
    expect(wrapper.findAll('.num-prefix').map((prefix) => prefix.text())).toEqual(['X', 'Y'])
    const inputs = wrapper.findAll('input.num')
    expect((inputs[0]!.element as HTMLInputElement).value).toBe('10')
    expect((inputs[1]!.element as HTMLInputElement).value).toBe('20')
  })

  it('缺省坐标留空，不写死 0', () => {
    const wrapper = mountCoord({ by: 'point' })
    const inputs = wrapper.findAll('input.num')
    expect((inputs[0]!.element as HTMLInputElement).value).toBe('')
    expect((inputs[1]!.element as HTMLInputElement).value).toBe('')
  })

  it('改 X：by 固定 point，保留 Y', async () => {
    const wrapper = mountCoord({ by: 'point', x: 10, y: 20 })
    await wrapper.findAll('input.num')[0]!.setValue('30')
    expect(wrapper.emitted('update:value')?.[0]?.[0]).toEqual({ by: 'point', x: 30, y: 20 })
  })

  it('改 Y：by 固定 point，保留 X', async () => {
    const wrapper = mountCoord({ by: 'point', x: 10, y: 20 })
    await wrapper.findAll('input.num')[1]!.setValue('40')
    expect(wrapper.emitted('update:value')?.[0]?.[0]).toEqual({ by: 'point', x: 10, y: 40 })
  })

  it('清空坐标写 undefined（JSON 里省略）', async () => {
    const wrapper = mountCoord({ by: 'point', x: 10, y: 20 })
    await wrapper.findAll('input.num')[0]!.setValue('')
    const emitted = wrapper.emitted('update:value')?.[0]?.[0] as Target
    expect(emitted.x).toBeUndefined()
    expect(emitted.y).toBe(20)
  })

  it('disabled 默认 false，传入后透传', () => {
    expect(mountCoord({ by: 'point', x: 0, y: 0 }).find('.num-wrap').attributes('data-disabled')).toBe(
      'false',
    )
    expect(mountCoord({ by: 'point', x: 0, y: 0 }, true).find('.num-wrap').attributes('data-disabled')).toBe(
      'true',
    )
  })
})
