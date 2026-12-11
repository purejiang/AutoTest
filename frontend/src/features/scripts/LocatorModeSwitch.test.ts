import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { LocatorMode } from '@/lib/target'

import LocatorModeSwitch from './LocatorModeSwitch.vue'

const stubs = { 'el-icon': { template: '<i class="el-icon"><slot /></i>' } }

function mountSwitch(modelValue: LocatorMode, disabled = false) {
  return mount(LocatorModeSwitch, { props: { modelValue, disabled }, global: { stubs } })
}

describe('LocatorModeSwitch', () => {
  it('用 AppTabs segmented 渲染两档定位方式，aria-label 为「定位方式」', () => {
    const wrapper = mountSwitch('element')
    expect(wrapper.classes()).toContain('app-tabs--segmented')
    expect(wrapper.attributes('role')).toBe('tablist')
    expect(wrapper.attributes('aria-label')).toBe('定位方式')
    const tabs = wrapper.findAll('[role="tab"]')
    expect(tabs.map((tab) => tab.text())).toEqual(['元素定位', '坐标定位'])
    expect(tabs[0]?.attributes('aria-selected')).toBe('true')
    expect(tabs[1]?.attributes('aria-selected')).toBe('false')
    expect(tabs[0]?.classes()).toContain('active')
  })

  it('当前为坐标定位时元素档不选中', () => {
    const tabs = mountSwitch('point').findAll('[role="tab"]')
    expect(tabs[0]?.attributes('aria-selected')).toBe('false')
    expect(tabs[1]?.attributes('aria-selected')).toBe('true')
  })

  it('点击坐标定位 emit point，点击元素定位 emit element', async () => {
    const fromElement = mountSwitch('element')
    await fromElement.findAll('[role="tab"]')[1]?.trigger('click')
    expect(fromElement.emitted('update:modelValue')).toEqual([['point']])

    const fromPoint = mountSwitch('point')
    await fromPoint.findAll('[role="tab"]')[0]?.trigger('click')
    expect(fromPoint.emitted('update:modelValue')).toEqual([['element']])
  })

  it('disabled 默认 false；传入 true 时两项都禁用且不 emit', async () => {
    const enabled = mountSwitch('element')
    expect(enabled.findAll('[role="tab"]')[0]?.attributes('disabled')).toBeUndefined()
    expect(enabled.findAll('[role="tab"]')[1]?.attributes('disabled')).toBeUndefined()

    const disabled = mountSwitch('element', true)
    const tabs = disabled.findAll('[role="tab"]')
    expect(tabs[0]?.attributes('disabled')).toBeDefined()
    expect(tabs[1]?.attributes('disabled')).toBeDefined()
    expect(tabs[0]?.attributes('aria-disabled')).toBe('true')
    await tabs[1]?.trigger('click')
    expect(disabled.emitted('update:modelValue')).toBeUndefined()
  })
})
