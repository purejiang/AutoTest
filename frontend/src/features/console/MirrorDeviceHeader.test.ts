import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import MirrorDeviceHeader from './MirrorDeviceHeader.vue'

vi.mock('@/api/devices', async () => {
  const { ref } = await import('vue')
  return {
    useDeviceInfo: () => ({
      data: ref({
        serial: 'dev-1',
        state: 'device',
        brand: 'Xiaomi',
        model: '23127PN0CC',
        android_version: '16',
        sdk: 36,
        screen_width: 1200,
        screen_height: 2670,
        busy: false,
      }),
      isError: ref(false),
      refetch: vi.fn(),
    }),
    useMirrorStatus: () => ({
      data: ref({ active: true, width: 600, height: 1334 }),
      isError: ref(false),
      refetch: vi.fn(),
    }),
  }
})

const device = {
  serial: 'dev-1',
  state: 'device',
  brand: 'Xiaomi',
  model: '23127PN0CC',
  android_version: '16',
  sdk: 36,
  screen_width: 1200,
  screen_height: 2670,
  rotation: 0,
  mirror: { active: true },
  busy: false,
}

function mountHeader(props: Record<string, unknown> = {}) {
  return mount(MirrorDeviceHeader, {
    props: {
      serial: 'dev-1',
      selectedDevice: device,
      idle: false,
      starting: false,
      streaming: true,
      displayPrefs: {
        touchPosition: false,
        touchRipple: false,
        swipeEffect: false,
        touchEffect: false,
      },
      scriptEffect: false,
      ...props,
    },
    global: {
      stubs: {
        'el-icon': { template: '<span class="el-icon"><slot /></span>' },
        'el-switch': true,
      },
    },
  })
}

describe('MirrorDeviceHeader device info popover', () => {
  it('places a question button beside the device name and hides the popover initially', () => {
    const wrapper = mountHeader()
    const name = wrapper.find('.mh-name')
    expect(name.text()).toBe('Xiaomi 23127PN0CC')
    const button = wrapper.find('.mh-info-btn')
    expect(button.exists()).toBe(true)
    expect(button.attributes('aria-label')).toBe('查看设备信息')
    expect(wrapper.find('.device-info-pop').exists()).toBe(false)
  })

  it('opens on hover and closes after the pointer leaves', async () => {
    vi.useFakeTimers()
    try {
      const wrapper = mountHeader()
      await wrapper.find('.info-wrap').trigger('mouseenter')
      const pop = wrapper.find('.device-info-pop')
      expect(pop.exists()).toBe(true)
      expect(pop.text()).toContain('设备信息')
      expect(pop.text()).toContain('正常')
      expect(pop.text()).toContain('Android 16 · SDK 36')
      expect(pop.text()).toContain('1200 × 2670')
      expect(pop.text()).toContain('镜像中 600×1334')
      expect(pop.text()).toContain('dev-1')

      await wrapper.find('.info-wrap').trigger('mouseleave')
      expect(wrapper.find('.device-info-pop').exists()).toBe(true)
      vi.advanceTimersByTime(200)
      await wrapper.vm.$nextTick()
      expect(wrapper.find('.device-info-pop').exists()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('toggles fullscreen and emits the event; Escape exits fullscreen', async () => {
    const wrapper = mountHeader()
    const fullscreenButton = () => wrapper.findAll('button').find((item) => item.text().includes('全屏'))
    expect(fullscreenButton()).toBeTruthy()
    expect(fullscreenButton()!.text()).toContain('全屏')
    await fullscreenButton()!.trigger('click')
    expect(wrapper.emitted('toggle-fullscreen')).toHaveLength(1)

    const active = mountHeader({ fullscreen: true })
    const exitButton = active.findAll('button').find((item) => item.text().includes('退出全屏'))
    expect(exitButton).toBeTruthy()
    expect(exitButton!.attributes('aria-pressed')).toBe('true')
    await exitButton!.trigger('click')
    expect(active.emitted('toggle-fullscreen')).toHaveLength(1)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(active.emitted('toggle-fullscreen')).toHaveLength(2)
  })

  it('toggles pinned state on click and closes on Escape', async () => {
    const wrapper = mountHeader()
    const button = wrapper.find('.mh-info-btn')
    await button.trigger('click')
    expect(wrapper.find('.device-info-pop').exists()).toBe(true)
    expect(button.attributes('aria-expanded')).toBe('true')
    // 固定后移开鼠标也不关闭
    await wrapper.find('.info-wrap').trigger('mouseleave')
    expect(wrapper.find('.device-info-pop').exists()).toBe(true)
    // 再点一次关闭
    await button.trigger('click')
    expect(wrapper.find('.device-info-pop').exists()).toBe(false)

    // 点击打开后 Esc 关闭
    await button.trigger('click')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.device-info-pop').exists()).toBe(false)
  })
})
