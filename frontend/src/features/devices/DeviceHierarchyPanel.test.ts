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
const container: HierarchyNode = {
  class_name: 'android.widget.LinearLayout',
  text: '',
  resource_id: 'form',
  content_desc: '',
  package: 'com.demo',
  bounds: [0, 0, 1080, 1200],
  clickable: false,
  enabled: true,
  visible: true,
  children: [button],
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
  children: [container],
}
const tree = buildInspectorTree(root)

// 与测试树结构一致的原始 dump（节点数 3，先序对齐）；多带了精简树没有的 checkable 属性。
const RAW_XML = [
  '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>',
  '<hierarchy rotation="0">',
  '<node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.demo" content-desc="" checkable="false" clickable="false" enabled="true" visible-to-user="true" bounds="[0,0][1080,2400]">',
  '<node index="0" text="" resource-id="form" class="android.widget.LinearLayout" package="com.demo" content-desc="" checkable="false" clickable="false" enabled="true" visible-to-user="true" bounds="[0,0][1080,1200]">',
  '<node index="0" text="登录" resource-id="btn_login" class="android.widget.Button" package="com.demo" content-desc="" checkable="false" clickable="true" enabled="true" visible-to-user="true" bounds="[100,200][300,260]" />',
  '</node>',
  '</node>',
  '</hierarchy>',
].join('')

const popoverStub = {
  name: 'ElPopover',
  template: '<div><slot name="reference" /><slot /></div>',
}
const stubs = {
  'el-popover': popoverStub,
  'el-icon': { template: '<i class="el-icon"><slot /></i>' },
}

function mountPanel(selectedKey: string | null = '0-0-0', extraProps: Record<string, unknown> = {}) {
  return mount(DeviceHierarchyPanel, {
    props: { tree, selectedKey, rawXml: RAW_XML, elapsedMs: 420, ...extraProps },
    global: { stubs },
  })
}

function mountEmbedded(selectedKey: string | null = null) {
  return mount(DeviceHierarchyPanel, {
    props: { tree, variant: 'embedded' as const, selectedKey, rawXml: RAW_XML, elapsedMs: 420 },
    global: { stubs },
  })
}

describe('DeviceHierarchyPanel', () => {
  it('renders header, tree rows, elapsed meta and node info card', () => {
    const wrapper = mountPanel()
    expect(wrapper.find('.hierarchy-head').text()).toContain('设备层级')
    expect(wrapper.find('.hierarchy-meta').text()).toBe('0.42s')
    expect(wrapper.findAll('.hierarchy-row')).toHaveLength(3)
    expect(wrapper.find('.tree-elbow').exists()).toBe(false)
    expect(wrapper.findAll('.tree-v').map((guide) => guide.attributes('style'))).toContain('left: 15px;')
    expect(wrapper.findAll('.tree-v').map((guide) => guide.attributes('style'))).toContain('left: 33px;')
    expect(wrapper.text()).toContain('frame')
    expect(wrapper.text()).toContain('FrameLayout')
    expect(wrapper.text()).toContain('button')
    expect(wrapper.text()).toContain('「登录」')
    expect(wrapper.find('.hierarchy-info').text()).toContain('android.widget.Button')
    expect(wrapper.find('.hierarchy-info').text()).toContain('登录')
    expect(wrapper.find('.hierarchy-info').text()).toContain('btn_login')
    expect(wrapper.find('.hierarchy-info').text()).toContain('[100,200][300,260]')
    expect(wrapper.find('.hierarchy-info').text()).toContain('可点击')
    expect(wrapper.find('.hierarchy-info').text()).toContain('resource_id=btn_login')
    expect(wrapper.find('.hierarchy-foot').text()).toContain('复制选择器')
    expect(wrapper.findAll('.hierarchy-detail .app-tabs__tab').map((tab) => tab.text())).toEqual([
      '简介',
      '原始 XML',
    ])
  })

  it('collapses children and expands them again', async () => {
    const wrapper = mountPanel(null)
    expect(wrapper.findAll('.hierarchy-row')).toHaveLength(3)
    await wrapper.find('.hierarchy-row .hierarchy-chev').trigger('click')
    expect(wrapper.findAll('.hierarchy-row')).toHaveLength(1)
    await wrapper.find('.hierarchy-row .hierarchy-chev').trigger('click')
    expect(wrapper.findAll('.hierarchy-row')).toHaveLength(3)
  })

  it('filters rows by search text and clears the filter', async () => {
    const wrapper = mountPanel(null)
    await wrapper.find('.hierarchy-search input').setValue('登录')
    expect(wrapper.findAll('.hierarchy-row')).toHaveLength(1)
    expect(wrapper.text()).toContain('Button')
    await wrapper.find('.hierarchy-search-clear').trigger('click')
    expect(wrapper.findAll('.hierarchy-row')).toHaveLength(3)
  })

  it('底部切换按钮在简介与原始 XML 之间切换，原始 XML 只展示选中元素', async () => {
    const wrapper = mountPanel('0-0-0')
    const tabs = wrapper.findAll('.hierarchy-detail .app-tabs__tab')
    expect(tabs[0].classes()).toContain('active')
    expect(wrapper.find('.hierarchy-info').exists()).toBe(true)

    await tabs[1].trigger('click')
    expect(tabs[1].classes()).toContain('active')
    expect(wrapper.find('.hierarchy-info').exists()).toBe(false)
    const raw = wrapper.find('.hierarchy-raw').text()
    expect(raw).toContain('class="android.widget.Button"')
    expect(raw).toContain('text="登录"')
    // 保留原始 dump 里精简树没有的属性，说明取的是原始 XML 而不是重建结果。
    expect(raw).toContain('checkable="false"')
    expect(raw).toContain('bounds="[100,200][300,260]"')
    expect(raw).not.toContain('LinearLayout')
    expect(raw).not.toContain('<hierarchy')
    expect(wrapper.find('.hierarchy-raw-note').exists()).toBe(false)
  })

  it('选中最顶部根节点时原始 XML 展示整份文档', async () => {
    const wrapper = mountPanel('0')
    await wrapper.findAll('.hierarchy-detail .app-tabs__tab')[1].trigger('click')
    const raw = wrapper.find('.hierarchy-raw').text()
    expect(raw).toContain('<hierarchy rotation="0">')
    expect(raw).toContain('android.widget.FrameLayout')
    expect(raw).toContain('android.widget.Button')
  })

  it('未选中节点时详情区显示占位提示', async () => {
    const wrapper = mountPanel(null)
    expect(wrapper.find('.hierarchy-empty-detail').text()).toContain('选择树节点查看简介')
    await wrapper.findAll('.hierarchy-detail .app-tabs__tab')[1].trigger('click')
    expect(wrapper.find('.hierarchy-empty-detail').text()).toContain('选择树节点查看原始 XML')
  })

  it('原始 XML 不可用时按层级树重建并提示原因', async () => {
    const wrapper = mountPanel('0-0-0', {
      rawXml: null,
      rawUnavailable: 'raw xml not supported by current driver',
    })
    await wrapper.findAll('.hierarchy-detail .app-tabs__tab')[1].trigger('click')
    expect(wrapper.find('.hierarchy-raw-note').text()).toContain('raw xml not supported by current driver')
    const raw = wrapper.find('.hierarchy-raw').text()
    expect(raw).toContain('class="android.widget.Button"')
    expect(raw).toContain('text="登录"')
  })

  it('节点详情区可折叠，点页签或折叠按钮都能再展开', async () => {
    const wrapper = mountPanel('0-0-0')
    const toggle = wrapper.find('.hierarchy-detail-toggle')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(wrapper.find('.hierarchy-detail-body').exists()).toBe(true)

    await toggle.trigger('click')
    expect(wrapper.find('.hierarchy-detail').classes()).toContain('is-collapsed')
    expect(wrapper.find('.hierarchy-detail-body').exists()).toBe(false)
    expect(toggle.attributes('aria-expanded')).toBe('false')

    // 折叠时点页签 = 展开并切到对应视图。
    await wrapper.findAll('.hierarchy-detail .app-tabs__tab')[1].trigger('click')
    expect(wrapper.find('.hierarchy-detail').classes()).not.toContain('is-collapsed')
    expect(wrapper.find('.hierarchy-raw').exists()).toBe(true)

    // 再收起后点折叠按钮，回到之前的原始 XML 页签。
    await toggle.trigger('click')
    expect(wrapper.find('.hierarchy-detail-body').exists()).toBe(false)
    await toggle.trigger('click')
    expect(wrapper.find('.hierarchy-raw').exists()).toBe(true)
  })

  it('emits refresh/close from the header', async () => {
    const wrapper = mountPanel(null)
    await wrapper.find('button[title="刷新层级"]').trigger('click')
    await wrapper.find('button[title="关闭层级"]').trigger('click')
    expect(wrapper.emitted('refresh')).toHaveLength(1)
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('emits select on row click', async () => {
    const wrapper = mountPanel(null)
    await wrapper.findAll('.hierarchy-row')[2].trigger('click')
    expect(wrapper.emitted('update:selectedKey')?.[0]).toEqual(['0-0-0'])
  })

  it('外部 selectedKey 变化后把对应层级行滚到可见区域', async () => {
    const original = Element.prototype.scrollIntoView
    const spy = vi.fn()
    Element.prototype.scrollIntoView = spy as unknown as typeof Element.prototype.scrollIntoView
    try {
      const wrapper = mountPanel(null)
      await wrapper.setProps({ selectedKey: '0-0-0' })
      await nextTick()
      await nextTick()
      expect(spy).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' })
    } finally {
      Element.prototype.scrollIntoView = original
    }
  })
})

describe('DeviceHierarchyPanel embedded 变体', () => {
  it('隐藏缩略图 / 底部动作 / 关闭按钮，标题、耗时与刷新保留', () => {
    const wrapper = mountEmbedded()
    expect(wrapper.find('.hierarchy-head').text()).toContain('设备层级')
    expect(wrapper.find('.hierarchy-meta').text()).toBe('0.42s')
    expect(wrapper.find('.hierarchy-mini').exists()).toBe(false)
    expect(wrapper.find('.hierarchy-foot').exists()).toBe(false)
    expect(wrapper.find('button[title="关闭层级"]').exists()).toBe(false)
    expect(wrapper.find('button[title="刷新层级"]').exists()).toBe(true)
    // embedded 没有关闭入口，也不会发 close。
    expect(wrapper.emitted('close')).toBeUndefined()
  })

  it('搜索、筛选与选中仍工作，信息卡与 drawer 一致', async () => {
    const wrapper = mountEmbedded()
    expect(wrapper.findAll('.hierarchy-row')).toHaveLength(3)

    await wrapper.find('.hierarchy-search input').setValue('登录')
    expect(wrapper.findAll('.hierarchy-row')).toHaveLength(1)

    await wrapper.find('.hierarchy-row').trigger('click')
    expect(wrapper.emitted('update:selectedKey')?.[0]).toEqual(['0-0-0'])

    await wrapper.setProps({ selectedKey: '0-0-0' })
    expect(wrapper.find('.hierarchy-info').text()).toContain('android.widget.Button')
    expect(wrapper.find('.hierarchy-info').text()).toContain('登录')
  })

  it('embedded 下刷新仍可用', async () => {
    const wrapper = mountEmbedded()
    await wrapper.find('button[title="刷新层级"]').trigger('click')
    expect(wrapper.emitted('refresh')).toHaveLength(1)
  })
})

describe('DeviceHierarchyPanel 顶部截图预览', () => {
  it('drawer 顶部展示真实截图 + 层级画框（镜像上不再叠框）', () => {
    const wrapper = mountPanel('0-0-0', { imageUrl: 'blob:device-shot' })
    const preview = wrapper.find('.hierarchy-preview')
    expect(preview.exists()).toBe(true)
    expect(preview.find('.hierarchy-preview-img').attributes('src')).toBe('blob:device-shot')
    // 前两层 + 可点击节点都画框：测试树 root / container / button 共 3 个
    expect(preview.findAll('.overlay-box')).toHaveLength(3)
    expect(preview.findAll('.overlay-box.selected')).toHaveLength(1)
  })

  it('没有截图时显示占位说明，不渲染画框', () => {
    const wrapper = mountPanel()
    expect(wrapper.find('.hierarchy-preview-placeholder').text()).toContain('暂无截图')
    expect(wrapper.find('.overlay-box').exists()).toBe(false)
  })

  it('embedded 变体不渲染预览（截图舞台在弹窗外）', () => {
    const wrapper = mount(DeviceHierarchyPanel, {
      props: { tree, variant: 'embedded', imageUrl: 'blob:device-shot' },
      global: { stubs },
    })
    expect(wrapper.find('.hierarchy-preview').exists()).toBe(false)
  })
})
