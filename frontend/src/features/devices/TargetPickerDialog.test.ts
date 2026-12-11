import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { HierarchyNode } from '@/types/api'

import TargetPickerDialog from './TargetPickerDialog.vue'

// 层级根节点在 vi.mock 工厂里被用到，必须用 vi.hoisted 先于 import 求值。
const { rootNode } = vi.hoisted(() => {
  const button = {
    class_name: 'android.widget.Button',
    text: '登录',
    resource_id: 'btn_login',
    content_desc: '',
    package: 'com.demo',
    bounds: [40, 300, 240, 360],
    clickable: true,
    enabled: true,
    visible: true,
    children: [],
  }
  const root = {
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
  return { rootNode: root as unknown as import('@/types/api').HierarchyNode }
})

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn() }),
}))

vi.mock('@/api/devices', async () => {
  const { ref } = await import('vue')
  return {
    useDevices: () => ({
      data: ref([{ serial: 'emulator-5554', state: 'device', brand: 'Google', model: 'Pixel 7' }]),
      isPending: ref(false),
    }),
    useDeviceSnapshot: () => ({
      imageUrl: ref('blob:mock'),
      hierarchy: ref({ node: rootNode, raw: null, elapsedMs: 12 }),
      isFetching: ref(false),
      error: ref(null),
      refetch: async () => {},
    }),
  }
})

const dialogStub = {
  props: ['modelValue', 'title', 'width', 'appendToBody', 'destroyOnClose'],
  emits: ['update:modelValue'],
  template: '<div class="dialog"><slot /></div>',
}
const selectStub = {
  props: ['modelValue', 'size', 'filterable', 'placeholder'],
  emits: ['update:modelValue'],
  template: '<div class="select"><slot /></div>',
}
const optionStub = {
  props: ['value', 'label'],
  template: '<div class="option">{{ label }}</div>',
}
const buttonStub = {
  props: ['disabled', 'type', 'size', 'loading'],
  emits: ['click'],
  template: '<button :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
}
const skeletonStub = { template: '<div class="skeleton" />' }
const emptyStub = { template: '<div class="empty"><slot /></div>' }
const passthrough = { template: '<div><slot /></div>' }

// 截图舞台用轻量 stub：只验证编排（select / pick-point 事件 → 状态 → 回填）。
const screenInspectorStub = {
  name: 'ScreenInspector',
  props: [
    'root',
    'imageUrl',
    'loading',
    'error',
    'hierarchyMs',
    'selectedKey',
    'hoverKey',
    'depth',
    'onlyClickable',
    'pickMode',
  ],
  emits: ['refresh', 'hover', 'select', 'pick-point'],
  template: `<div class="screen-stub">
    <button class="stub-select" @click="$emit('select', '0-0')">选元素</button>
    <button class="stub-point" @click="$emit('pick-point', { x: 120, y: 240 })">选坐标</button>
  </div>`,
}

function mountDialog(props: Record<string, unknown> = {}) {
  return mount(TargetPickerDialog, {
    props: { open: true, ...props },
    global: {
      stubs: {
        'el-dialog': dialogStub,
        'el-select': selectStub,
        'el-option': optionStub,
        'el-button': buttonStub,
        'el-skeleton': skeletonStub,
        'el-empty': emptyStub,
        'el-popover': passthrough,
        ScreenInspector: screenInspectorStub,
      },
    },
  })
}

function findButton(wrapper: ReturnType<typeof mountDialog>, text: string) {
  const button = wrapper.findAll('button').find((item) => item.text().includes(text))
  if (!button) throw new Error(`没有找到「${text}」按钮`)
  return button
}

describe('TargetPickerDialog 编排', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    // 层级面板选中节点后会滚动到对应行；happy-dom 没有实现 scrollIntoView。
    Element.prototype.scrollIntoView = vi.fn()
  })

  it('点截图选元素后「用作步骤目标」回填 Target 并关闭弹窗', async () => {
    const wrapper = mountDialog()
    // 层级面板与舞台共用同一个设备层级（embedded 面板渲染了根 + 按钮两行）。
    expect(wrapper.findAll('.hierarchy-row')).toHaveLength(2)

    await wrapper.find('.stub-select').trigger('click')
    const button = findButton(wrapper, '用作步骤目标')
    expect(button.attributes('disabled')).toBeUndefined()
    await button.trigger('click')

    expect(wrapper.emitted('pick')?.[0]?.[0]).toEqual({ by: 'text', value: '登录', index: 0 })
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('坐标模式点截图后「使用坐标」回填设备坐标与源分辨率', async () => {
    const wrapper = mountDialog({ pickMode: 'point' })
    await wrapper.find('.stub-point').trigger('click')
    expect(wrapper.text()).toContain('120, 240')

    const button = findButton(wrapper, '使用坐标')
    expect(button.attributes('disabled')).toBeUndefined()
    await button.trigger('click')

    expect(wrapper.emitted('pick')?.[0]?.[0]).toEqual({
      by: 'point',
      x: 120,
      y: 240,
      source_screen: [1080, 2400],
    })
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('层级面板里选中节点也会驱动底部操作栏', async () => {
    const wrapper = mountDialog()
    const rows = wrapper.findAll('.hierarchy-row')
    await rows[1]!.trigger('click')

    // 选中后底部操作栏显示该节点可回填的选择器与「用作步骤目标」。
    expect(wrapper.text()).toContain('btn_login')
    const button = findButton(wrapper, '用作步骤目标')
    expect(button.attributes('disabled')).toBeUndefined()
    await button.trigger('click')
    expect(wrapper.emitted('pick')?.[0]?.[0]).toMatchObject({ by: 'text', value: '登录', index: 0 })
  })
})
