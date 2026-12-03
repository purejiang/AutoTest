import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import StatusBarView from './StatusBarView.vue'

const tooltipStub = {
  props: ['disabled', 'placement', 'popperClass'],
  template: '<div class="tooltip-stub"><slot /><slot name="content" /></div>',
}

const global = { stubs: { 'el-tooltip': tooltipStub } }

describe('StatusBarView', () => {
  it('shows backend status, device and idle run', () => {
    const wrapper = mount(StatusBarView, {
      props: { health: 'ok', host: '127.0.0.1:8787' },
      global,
    })
    const text = wrapper.text()
    expect(text).toContain('后端正常 · 127.0.0.1:8787')
    expect(text).toContain('未选择设备')
    expect(text).toContain('正在执行脚本：')
    expect(text).toContain('无')
    expect(wrapper.find('.statusbar').attributes('aria-label')).toBe('状态栏')
  })

  it('shows offline backend with error dot and hides host', () => {
    const wrapper = mount(StatusBarView, {
      props: { health: 'offline', host: '127.0.0.1:8787' },
      global,
    })
    expect(wrapper.text()).toContain('后端离线')
    expect(wrapper.text()).not.toContain('127.0.0.1:8787')
    expect(wrapper.find('.sb-btn .dot').classes()).toContain('err')
  })

  it('shows selected device state and running step progress', () => {
    const wrapper = mount(StatusBarView, {
      props: {
        health: 'ok',
        deviceLabel: 'Pixel 8',
        deviceState: 'online',
        run: { name: '下单主流程', status: 'running', stepIndex: 3, totalSteps: 12 },
      },
      global,
    })
    expect(wrapper.text()).toContain('Pixel 8 · 在线')
    expect(wrapper.text()).toContain('下单主流程 · 步骤 3/12')
    expect(wrapper.find('.sb-run').classes()).toContain('is-running')
    expect(wrapper.find('.sb-run').attributes('aria-live')).toBe('polite')
  })

  it('marks unauthorized device and paused run', () => {
    const wrapper = mount(StatusBarView, {
      props: {
        health: 'degraded',
        deviceLabel: 'Xiaomi 14',
        deviceState: 'unauthorized',
        run: { name: '登录', status: 'paused', stepIndex: 2, totalSteps: 8 },
      },
      global,
    })
    expect(wrapper.text()).toContain('Xiaomi 14 · 未授权')
    expect(wrapper.text()).toContain('登录 · 已暂停')
  })

  it('emits open-health and open-palette on click', async () => {
    const wrapper = mount(StatusBarView, {
      props: { health: 'ok', healthLines: ['状态：ok'] },
      global,
    })
    await wrapper.find('.sb-btn').trigger('click')
    expect(wrapper.emitted('open-health')).toHaveLength(1)
    await wrapper.findAll('.sb-btn')[1].trigger('click')
    expect(wrapper.emitted('open-palette')).toHaveLength(1)
    expect(wrapper.text()).toContain('状态：ok')
  })
})
