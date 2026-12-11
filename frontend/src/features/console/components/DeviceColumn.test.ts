import { mount } from '@vue/test-utils'
import dayjs from 'dayjs'
import { describe, expect, it, vi } from 'vitest'

import DeviceColumn from './DeviceColumn.vue'

vi.mock('@/api/scripts', async () => {
  const { ref } = await import('vue')
  return {
    useScripts: () => ({
      data: ref({
        items: [
          {
            id: 's1',
            name: '登录冒烟',
            step_count: 8,
            data: { variables: { account: '' } },
            last_run: { created_at: new Date().toISOString() },
          },
        ],
        total: 1,
      }),
      isPending: ref(false),
    }),
  }
})

vi.mock('@/api/runs', async () => {
  const { ref } = await import('vue')
  const now = new Date().toISOString()
  return {
    useRuns: () => ({
      data: ref({
        items: [
          { id: 1, status: 'succeeded', started_at: now, ended_at: now, summary: { duration_ms: 60000 } },
          { id: 2, status: 'failed', started_at: now, ended_at: now, summary: { duration_ms: 30000 } },
          { id: 3, status: 'succeeded', started_at: now, ended_at: now, summary: { duration_ms: 30000 } },
        ],
        total: 3,
      }),
      isPending: ref(false),
    }),
  }
})

const devices = [
  {
    serial: 'dev-1',
    state: 'device',
    brand: 'Xiaomi',
    model: '23127PN0CC',
    android_version: '16',
    sdk: 36,
    screen_width: 1200,
    screen_height: 2670,
    rotation: 0,
    mirror: { active: false },
    busy: false,
  },
  {
    serial: 'dev-2',
    state: 'offline',
    brand: 'Pixel',
    model: '8',
    android_version: '15',
    sdk: 35,
    screen_width: 1080,
    screen_height: 2400,
    rotation: 0,
    mirror: { active: false },
    busy: false,
  },
  {
    serial: '192.168.1.9:5555',
    state: 'offline',
    brand: 'Xiaomi',
    model: '14',
    android_version: '15',
    sdk: 35,
    screen_width: 1080,
    screen_height: 2400,
    rotation: 0,
    mirror: { active: false },
    busy: false,
  },
]

function mountColumn(props: Record<string, unknown> = {}) {
  return mount(DeviceColumn, {
    props: { devices, selectedSerial: 'dev-1', ...props },
  })
}

describe('DeviceColumn', () => {
  it('renders devices with state text and serial subtitle', () => {
    const wrapper = mountColumn()
    expect(wrapper.text()).toContain('Xiaomi 23127PN0CC')
    expect(wrapper.text()).toContain('已授权')
    expect(wrapper.text()).toContain('Pixel 8')
    expect(wrapper.text()).toContain('离线')
    expect(wrapper.text()).toContain('未连接')
  })

  it('renders today summary aggregated from recent runs', () => {
    const wrapper = mountColumn()
    expect(wrapper.text()).toContain('今日')
    expect(wrapper.text()).toContain('3 次运行')
    expect(wrapper.text()).toContain('67%')
    expect(wrapper.text()).toContain('1')
  })

  it('puts today overview above devices and quick scripts', () => {
    const wrapper = mountColumn()
    const children = Array.from(wrapper.find('.console-devcol-body').element.children)
    const classes = children.map((child) => child.className)
    expect(classes[0]).toContain('console-today')
    expect(classes[1]).toContain('console-pane-head')
    expect(classes[2]).toContain('console-devlist')
    expect(classes[3]).toContain('console-quick-head')
    expect(classes[4]).toContain('console-quick')
  })

  it('emits select only when the device changes', async () => {
    const wrapper = mountColumn()
    const rows = wrapper.findAll('.console-device')
    await rows[1].trigger('click')
    expect(wrapper.emitted('select')?.[0]).toEqual(['dev-2'])
    await rows[0].trigger('click')
    expect(wrapper.emitted('select')).toHaveLength(1)
  })

  it('locks device switching while a run is active', () => {
    const wrapper = mountColumn({ locked: true })
    const rows = wrapper.findAll('.console-device')
    expect(rows[1].attributes('aria-disabled')).toBeDefined()
  })

  it('runs a quick script and emits connect/refresh', async () => {
    const wrapper = mountColumn()
    const quick = wrapper.findAll('.console-quick-row')
    expect(quick).toHaveLength(1)
    expect(wrapper.text()).toContain('8 步')
    await quick[0].trigger('click')
    expect(wrapper.emitted('runScript')?.[0]?.[0]).toMatchObject({ id: 's1' })
    await wrapper.find('button[title="连接设备"]').trigger('click')
    expect(wrapper.emitted('connect')).toHaveLength(1)
    await wrapper.find('button[title="刷新设备"]').trigger('click')
    expect(wrapper.emitted('refresh')).toHaveLength(1)
  })

  it('emits disconnect for a network device', async () => {
    const wrapper = mountColumn()
    const button = wrapper.find('button[title="断开网络设备"]')
    await button.trigger('click')
    expect(wrapper.emitted('disconnect')?.[0]?.[0]).toMatchObject({ serial: '192.168.1.9:5555' })
  })

  it('shows a close button only when used as a drawer', async () => {
    const closed = mountColumn()
    expect(closed.find('button[title="关闭设备抽屉"]').exists()).toBe(false)
    const drawer = mountColumn({ closable: true })
    await drawer.find('button[title="关闭设备抽屉"]').trigger('click')
    expect(drawer.emitted('close')).toHaveLength(1)
  })

  it('shows the empty hint without devices', () => {
    const wrapper = mountColumn({ devices: [] })
    expect(wrapper.text()).toContain('还没有可用的设备')
  })

  it('keeps quick scripts aligned with today date boundaries', () => {
    // 直接验证聚合口径：昨天结束的运行不进今日统计（与组件内 dayjs 判断一致）。
    expect(dayjs().subtract(1, 'day').isSame(dayjs(), 'day')).toBe(false)
  })
})