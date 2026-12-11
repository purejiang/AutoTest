import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { HierarchyNode } from '@/types/api'

import TargetPickBar from './TargetPickBar.vue'
import { buildInspectorTree } from './lib/hierarchy'

function node(partial: Partial<HierarchyNode>): HierarchyNode {
  return {
    class_name: 'android.widget.FrameLayout',
    text: '',
    resource_id: '',
    content_desc: '',
    package: 'com.demo',
    bounds: [0, 0, 100, 50],
    clickable: false,
    enabled: true,
    visible: true,
    children: [],
    ...partial,
  }
}

const firstButton = node({
  class_name: 'android.widget.Button',
  text: '登录',
  resource_id: 'btn_login',
  bounds: [0, 0, 200, 60],
  clickable: true,
})
const secondButton = node({
  class_name: 'android.widget.Button',
  text: '登录',
  resource_id: 'btn_login_2',
  bounds: [0, 60, 200, 120],
  clickable: true,
})
const bareNode = node({
  class_name: 'android.widget.FrameLayout',
  bounds: [0, 120, 200, 180],
})
const hiddenNode = node({
  class_name: 'android.widget.TextView',
  text: '不可见',
  resource_id: 'hidden_label',
  bounds: [0, 180, 200, 240],
  visible: false,
})

const root = node({ children: [firstButton, secondButton, bareNode, hiddenNode] })
const tree = buildInspectorTree(root)

const buttonStub = {
  props: ['disabled', 'type', 'size', 'loading'],
  emits: ['click'],
  template: '<button :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
}

function mountBar(props: Record<string, unknown> = {}) {
  return mount(TargetPickBar, {
    props: { pickMode: 'element' as const, tree, ...props },
    global: { stubs: { 'el-button': buttonStub } },
  })
}

function applyButton(wrapper: ReturnType<typeof mountBar>) {
  const button = wrapper.findAll('button').find((item) => item.text().includes('用作步骤目标'))
  if (!button) throw new Error('没有找到「用作步骤目标」按钮')
  return button
}

describe('TargetPickBar 坐标模式', () => {
  it('未点击截图时不显示坐标，使用按钮禁用并提示单击截图', () => {
    const wrapper = mountBar({ pickMode: 'point' })
    expect(wrapper.text()).toContain('未选择')
    expect(wrapper.text()).toContain('单击截图选位置')
    expect(wrapper.find('button').attributes('disabled')).toBeDefined()
  })

  it('有拾取坐标时显示设备坐标并能回填', async () => {
    const wrapper = mountBar({ pickMode: 'point', pickPoint: { x: 120, y: 240 } })
    expect(wrapper.text()).toContain('120, 240')
    const button = wrapper.find('button')
    expect(button.attributes('disabled')).toBeUndefined()
    await button.trigger('click')
    expect(wrapper.emitted('apply-point')).toHaveLength(1)
    expect(wrapper.emitted('apply-element')).toBeUndefined()
  })
})

describe('TargetPickBar 元素模式', () => {
  it('按选中节点生成 Target（text + 文档顺序 index）', async () => {
    const wrapper = mountBar({ selectedKey: '0-1' })
    expect(wrapper.text()).toContain('text（文本）')
    expect(wrapper.text()).toContain('登录')
    expect(wrapper.text()).toContain('index 1')

    const button = applyButton(wrapper)
    expect(button.attributes('disabled')).toBeUndefined()
    await button.trigger('click')
    expect(wrapper.emitted('apply-element')?.[0]?.[0]).toEqual({ by: 'text', value: '登录', index: 1 })
  })

  it('多个可回填属性时可切换定位方式', async () => {
    const wrapper = mountBar({ selectedKey: '0-0' })
    const tabs = wrapper.findAll('.app-tabs__tab')
    expect(tabs.map((tab) => tab.text())).toEqual(['text（文本）', 'resource_id（资源 ID）'])

    await tabs[1]!.trigger('click')
    expect(wrapper.find('.pick-bar-code').text()).toBe('resource_id = btn_login')
    await applyButton(wrapper).trigger('click')
    expect(wrapper.emitted('apply-element')?.[0]?.[0]).toEqual({
      by: 'resource_id',
      value: 'btn_login',
      index: 0,
    })
  })

  it('节点不可见时禁用并说明原因', () => {
    const wrapper = mountBar({ selectedKey: '0-3' })
    expect(wrapper.text()).toContain('该节点不可见')
    expect(applyButton(wrapper).attributes('disabled')).toBeDefined()
  })

  it('节点没有可回填属性时禁用并说明原因', () => {
    const wrapper = mountBar({ selectedKey: '0-2' })
    expect(wrapper.text()).toContain('没有 text / 内容描述 / 资源 ID')
    expect(applyButton(wrapper).attributes('disabled')).toBeDefined()
  })

  it('未选节点时禁用并提示在截图或层级里选择', () => {
    const wrapper = mountBar()
    expect(wrapper.text()).toContain('在截图或右侧层级里选择节点')
    expect(applyButton(wrapper).attributes('disabled')).toBeDefined()
  })
})
