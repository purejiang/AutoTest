import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import type { HierarchyNode } from '@/types/api'

import DeviceHierarchyPanel from './DeviceHierarchyPanel.vue'
import { buildInspectorTree } from './lib/hierarchy'

const button: HierarchyNode = {
  class_name: 'android.widget.Button',
  text: '登录',
  resource_id: 'btn_login',
  content_desc: '',
  package: 'com.demo',
  bounds: [100, 200, 300, 260],
  clickable: true,
  enabled: true,
  visible: true,
  children: [],
}
const root: HierarchyNode = {
  class_name: 'android.widget.FrameLayout',
  text: '',
  resource_id: '',
  content_desc: '',
  package: 'com.demo',
  bounds: [0, 0, 1080, 2400],
  clickable: false,
  enabled: true,
  visible: true,
  children: [button],
}
const tree = buildInspectorTree(root)

const passthrough = { template: '<div><slot /></div>' }
const buttonStub = {
  name: 'ElButton',
  emits: ['click'],
  template: '<button class="fake-button" @click="$emit(\'click\', $event)"><slot /></button>',
}

function mountPanel(selectedKey: string | null = '0-0') {
  return mount(DeviceHierarchyPanel, {
    props: { tree, selectedKey, rawXml: '<hierarchy />' },
    global: {
      stubs: {
        'el-button': buttonStub,
        'el-tooltip': passthrough,
        'el-input': true,
        'el-checkbox': true,
      },
    },
  })
}

describe('DeviceHierarchyPanel', () => {
  it('renders tree rows, selected details and selectors', () => {
    const wrapper = mountPanel()
    expect(wrapper.findAll('.hierarchy-row')).toHaveLength(2)
    expect(wrapper.text()).toContain('[Button] 登录')
    expect(wrapper.text()).toContain('text：登录')
    expect(wrapper.text()).toContain('text=登录')
    expect(wrapper.text()).toContain('btn_login')
    expect(wrapper.find('.hierarchy-raw').text()).toContain('<hierarchy />')
  })

  it('外部 selectedKey 变化后把对应层级行滚到可见区域', async () => {
    const original = Element.prototype.scrollIntoView
    const spy = vi.fn()
    Element.prototype.scrollIntoView = spy as unknown as typeof Element.prototype.scrollIntoView
    try {
      const wrapper = mountPanel(null)
      await wrapper.setProps({ selectedKey: '0-0' })
      await nextTick()
      await nextTick()
      expect(spy).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' })
    } finally {
      Element.prototype.scrollIntoView = original
    }
  })

  it('emits select on row click and close/refresh actions', async () => {
    const wrapper = mountPanel(null)
    await wrapper.findAll('.hierarchy-row')[1].trigger('click')
    expect(wrapper.emitted('update:selectedKey')?.[0]).toEqual(['0-0'])
    const buttons = wrapper.findAll('.fake-button')
    await buttons[0].trigger('click')
    expect(wrapper.emitted('refresh')).toHaveLength(1)
    await buttons[1].trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })
})
