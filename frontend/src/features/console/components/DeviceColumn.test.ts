import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import DeviceColumn from './DeviceColumn.vue'

vi.mock('@/api/scripts', async () => {
  const { ref } = await import('vue')
  return {
    useScripts: () => ({
      data: ref({
        items: [{ id: 's1', name: '登录冒烟', step_count: 8, data: { variables: { account: '' } } }],
        total: 1,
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
    expect(wrapper.text()).toContain('1/2')
  })

  it('emits select only when the device changes', async () => {
    const wrapper = mountColumn()
    const rows = wrapper.findAll('.console-device')
    await rows[1].trigger('click')
    expect(wrapper.emitted('select')?.[0]).toEqual(['dev-2'])
    await rows[0].trigger('click')
    expect(wrapper.emitted('select')).toHaveLength(1)
  })

  it('locks device switching while a run is active', async () => {
    const wrapper = mountColumn({ locked: true })
    const rows = wrapper.findAll('.console-device')
    expect(rows[1].attributes('disabled')).toBeDefined()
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

  it('shows the empty hint without devices', () => {
    const wrapper = mountColumn({ devices: [] })
    expect(wrapper.text()).toContain('还没有可用的设备')
  })
})