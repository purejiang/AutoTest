import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import MirrorStatusOverlay from './MirrorStatusOverlay.vue'

const buttonStub = {
  name: 'ElButton',
  props: ['type'],
  emits: ['click'],
  template: '<button @click="$emit(\'click\')"><slot /></button>',
}
const iconStub = { template: '<span class="el-icon"><slot /></span>' }

function mountOverlay(props: Record<string, unknown>) {
  return mount(MirrorStatusOverlay, {
    props: {
      status: 'streaming',
      error: null,
      hello: null,
      hasFrame: true,
      ...props,
    },
    global: { stubs: { 'el-button': buttonStub, 'el-icon': iconStub } },
  })
}

describe('MirrorStatusOverlay', () => {
  it('keeps the current frame while waiting for a mid-stream keyframe', () => {
    const wrapper = mountOverlay({ status: 'waiting-keyframe', hasFrame: true })
    expect(wrapper.find('.mirror-placeholder').exists()).toBe(false)
  })

  it('covers stale frames when the connection drops and offers immediate reconnect', async () => {
    const wrapper = mountOverlay({ status: 'reconnecting', hasFrame: false })
    expect(wrapper.text()).toContain('连接断开，正在重连…')
    const button = wrapper.findAll('button').find((item) => item.text().includes('立即重连'))
    expect(button).toBeTruthy()
    await button!.trigger('click')
    expect(wrapper.emitted('retry')).toHaveLength(1)
  })

  it('shows the error overlay and reconnect button even when a stale frame exists', async () => {
    const wrapper = mountOverlay({
      status: 'error',
      hasFrame: true,
      error: 'SCRCPY_FAILED：镜像重启失败',
    })
    expect(wrapper.find('.mirror-placeholder').exists()).toBe(true)
    expect(wrapper.text()).toContain('镜像已断开')
    expect(wrapper.text()).toContain('镜像重启失败')
    const button = wrapper.findAll('button').find((item) => item.text().includes('重新连接'))
    expect(button).toBeTruthy()
    await button!.trigger('click')
    expect(wrapper.emitted('retry')).toHaveLength(1)
  })

  it('starts an idle mirror from the overlay', async () => {
    const wrapper = mountOverlay({ status: 'idle', hasFrame: false })
    expect(wrapper.text()).toContain('镜像未启动')
    await wrapper.findAll('button')[0].trigger('click')
    expect(wrapper.emitted('start')).toHaveLength(1)
  })
})
