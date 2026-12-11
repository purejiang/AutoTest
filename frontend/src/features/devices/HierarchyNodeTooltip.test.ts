import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { HierarchyNode } from '@/types/api'

import HierarchyNodeTooltip from './HierarchyNodeTooltip.vue'
import { tipRows } from './lib/hierarchy'

function node(overrides: Partial<HierarchyNode> = {}): HierarchyNode {
  return {
    class_name: 'android.widget.Button',
    text: '登录',
    resource_id: 'com.demo:id/btn_login',
    content_desc: '',
    package: 'com.demo',
    bounds: [0, 0, 100, 100],
    clickable: true,
    enabled: true,
    visible: true,
    children: [],
    ...overrides,
  }
}

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect
}

function fakeContainer(): HTMLElement {
  const container = document.createElement('div')
  container.getBoundingClientRect = () => rect(10, 20, 200, 100)
  return container
}

describe('HierarchyNodeTooltip', () => {
  it('renders the title, depth and node rows', () => {
    const wrapper = mount(HierarchyNodeTooltip, {
      props: {
        rows: tipRows(node(), 2),
        title: 'Button',
        depth: 2,
        pointer: { clientX: 20, clientY: 30 },
        container: fakeContainer(),
      },
    })
    expect(wrapper.find('.tip-class').text()).toBe('Button')
    expect(wrapper.find('.tip-depth').text()).toBe('L2')
    expect(wrapper.findAll('.tip-grid > span').map((item) => item.text())).toEqual([
      'text',
      'id',
      '完整 id',
      'pkg',
      'bounds',
      '序号',
      '状态',
      '选择器',
    ])
    expect(wrapper.findAll('.tip-grid > b')[0]?.text()).toBe('登录')
  })

  it('hides the head when there is no title / depth', () => {
    const wrapper = mount(HierarchyNodeTooltip, {
      props: { rows: [], pointer: { clientX: 20, clientY: 30 }, container: fakeContainer() },
    })
    expect(wrapper.find('.tip-head').exists()).toBe(false)
    expect(wrapper.findAll('.tip-grid > span')).toHaveLength(0)
    expect(wrapper.find('.hierarchy-tip').attributes('role')).toBe('tooltip')
  })

  it('positions the tooltip next to the pointer inside the container', () => {
    const wrapper = mount(HierarchyNodeTooltip, {
      props: { rows: [], pointer: { clientX: 20, clientY: 30 }, container: fakeContainer() },
    })
    const style = (wrapper.find('.hierarchy-tip').element as HTMLElement).style
    expect(style.left).toBe('24px')
    expect(style.top).toBe('24px')
  })

  it('flips and clamps once the measured size overflows the container', async () => {
    const wrapper = mount(HierarchyNodeTooltip, {
      props: {
        rows: tipRows(node()),
        pointer: { clientX: 195, clientY: 110 },
        container: fakeContainer(),
      },
    })
    const tip = wrapper.find('.hierarchy-tip').element as HTMLElement
    Object.defineProperty(tip, 'offsetWidth', { value: 120, configurable: true })
    Object.defineProperty(tip, 'offsetHeight', { value: 80, configurable: true })
    await wrapper.setProps({ pointer: { clientX: 196, clientY: 111 } })
    await flushPromises()

    // 指针贴近右下角 -> 翻到左上侧，再夹在容器留白内。
    expect(tip.style.left).toBe('52px')
    expect(tip.style.top).toBe('6px')
  })

  it('applies maxWidth and renders nothing positional without a pointer', () => {
    const wrapper = mount(HierarchyNodeTooltip, {
      props: { rows: [], pointer: null, maxWidth: 220, container: fakeContainer() },
    })
    const style = (wrapper.find('.hierarchy-tip').element as HTMLElement).style
    expect(style.maxWidth).toBe('220px')
    expect(style.left).toBe('')
    expect(style.top).toBe('')
  })
})
