import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import type { Recording, RecordingEvent } from '@/types/api'

// 镜像 composable 依赖 WebCodecs/WS，单测里替换成固定 streaming 状态的假会话。
vi.mock('@/features/mirror/composables/useMirrorSession', async () => {
  const { ref } = await import('vue')
  return {
    useMirrorSession: () => ({
      status: ref('streaming'),
      hello: ref({ width: 1080, height: 2400, codec: 'h264', maxFps: 60 }),
      stats: ref({ fps: 60, serverFps: 60, decoded: 10, dropped: 0, drawMs: 1 }),
      error: ref(null),
      decoderMode: ref('annexb'),
      isSupported: true,
      startMirror: async () => undefined,
      stopMirror: async () => undefined,
      reconnect: () => undefined,
      requestKeyframe: () => undefined,
      sendTouch: () => true,
    }),
  }
})

vi.mock('@/features/mirror/composables/usePointerGestures', async () => {
  const { ref } = await import('vue')
  return {
    usePointerGestures: () => ({
      busy: ref(false),
      handlers: {
        onPointerDown: vi.fn(),
        onPointerMove: vi.fn(),
        onPointerUp: vi.fn(),
        onPointerCancel: vi.fn(),
        onPointerRawUpdate: vi.fn(),
      },
    }),
  }
})

import RecordingSessionView from './RecordingSessionView.vue'

const recording = {
  id: 'rec_live',
  name: '登录与搜索',
  mode: 'web',
  serial: 'adb-1',
  status: 'recording',
  started_at: new Date(Date.now() - 5_000).toISOString(),
  ended_at: null,
  event_count: 2,
  script_id: null,
  script_name: null,
  meta: null,
  created_at: new Date(Date.now() - 5_000).toISOString(),
} as Recording

const events: RecordingEvent[] = [
  {
    seq: 1,
    kind: 'tap',
    payload: { node: { by: 'text', value: '登录' } },
    confidence: 'high',
    created_at: new Date(Date.now() - 3_000).toISOString(),
  },
  {
    seq: 2,
    kind: 'input',
    payload: { text: '1380000' },
    confidence: 'high',
    created_at: new Date(Date.now() - 1_000).toISOString(),
  },
]

function mountSession(props: Record<string, unknown> = {}) {
  return mount(RecordingSessionView, {
    props: {
      recording,
      events,
      eventCount: 2,
      wsConnected: true,
      customNodes: [{ id: 'c1', type: 'assert', name: '检查会员标识', target: '会员', anchorSeq: 2 }],
      ...props,
    },
    global: { stubs: { CustomNodeDialog: true } },
  })
}

describe('RecordingSessionView', () => {
  it('renders REC session header, mirror info, events and custom node marks', () => {
    const wrapper = mountSession()
    const text = wrapper.text()
    expect(text).toContain('登录与搜索')
    expect(text).toContain('录制中')
    expect(text).toContain('REC')
    expect(text).toContain('1080×2400')
    expect(text).toContain('2 事件')
    expect(wrapper.find('.session-clock').text()).toMatch(/^\d{2}:\d{2}$/)
    expect(text).toContain('登录')
    expect(text).toContain('输入「1380000」')
    expect(text).toContain('CUSTOM')
    expect(text).toContain('检查会员标识')
    // 相对录制起点的偏移：00:02.0 / 00:04.0。
    expect(wrapper.text()).toMatch(/00:0[24]\.\d/)
  })

  it('emits pause / stop from the session header', async () => {
    const wrapper = mountSession()
    const buttons = wrapper.findAll('el-button')
    const pause = buttons.find((button) => button.text().includes('暂停'))
    const stop = buttons.find((button) => button.text().includes('停止'))
    expect(pause).toBeTruthy()
    expect(stop).toBeTruthy()
    await pause!.trigger('click')
    await stop!.trigger('click')
    expect(wrapper.emitted('pause')).toHaveLength(1)
    expect(wrapper.emitted('stop')).toHaveLength(1)
  })

  it('shows resume when paused and a read-only hint for physical mode', () => {
    const wrapper = mountSession({
      recording: { ...recording, mode: 'physical', status: 'paused' },
    })
    const text = wrapper.text()
    expect(text).toContain('已暂停')
    expect(text).toContain('PAUSED')
    expect(text).toContain('真机录制')
    expect(wrapper.findAll('el-button').some((button) => button.text().includes('继续'))).toBe(true)
  })
})