import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { mount } from '@vue/test-utils'
import { ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'

import type { Recording, RecordingEvent } from '@/types/api'

const recording: Recording = {
  id: 'rec_1',
  name: '登录与搜索',
  mode: 'web',
  serial: 'adb-1',
  status: 'stopped',
  started_at: new Date(Date.now() - 64_000).toISOString(),
  ended_at: new Date().toISOString(),
  event_count: 3,
  script_id: null,
  script_name: null,
  meta: { screen: [1080, 2400] },
  created_at: new Date(Date.now() - 64_000).toISOString(),
}

const events: RecordingEvent[] = [
  {
    seq: 1,
    kind: 'tap',
    payload: { node: { by: 'text', value: '登录' }, screenshot: '/artifacts/1.jpg' },
    confidence: 'high',
    created_at: new Date(Date.now() - 62_800).toISOString(),
  },
  {
    seq: 2,
    kind: 'input',
    payload: { text: '1380000' },
    confidence: 'high',
    created_at: new Date(Date.now() - 59_200).toISOString(),
  },
  {
    seq: 3,
    kind: 'swipe',
    payload: { from: { x: 540, y: 1800 }, to: { x: 540, y: 900 } },
    confidence: 'medium',
    created_at: new Date(Date.now() - 52_000).toISOString(),
  },
]

vi.mock('@/api/recordings', () => ({
  useRecording: () => ({
    data: ref(recording),
    isLoading: ref(false),
    isError: ref(false),
    error: ref(null),
    refetch: vi.fn(async () => undefined),
  }),
  useRecordingEvents: () => ({
    data: ref({ items: events, total: events.length }),
    isError: ref(false),
    error: ref(null),
    refetch: vi.fn(async () => undefined),
  }),
  useDeleteRecording: () => ({ mutate: vi.fn() }),
  useDeleteRecordingVideo: () => ({ mutate: vi.fn() }),
  useDeleteRecordingEvent: () => ({ mutate: vi.fn() }),
  useBulkDeleteRecordingEvents: () => ({ mutateAsync: vi.fn(async () => ({ deleted: 0, failed: [] })) }),
  useConvertRecording: () => ({ mutateAsync: vi.fn(), isPending: ref(false) }),
}))

vi.mock('@/api/devices', () => ({
  useDevices: () => ({
    data: ref([{ serial: 'adb-1', brand: 'Google', model: 'Pixel 8' }]),
  }),
}))

vi.mock('@/api/settings', () => ({
  useSettings: () => ({ data: ref({ effective: { 'scrcpy.max_fps': 60 } }) }),
}))

vi.mock('@/api/scripts', () => ({
  useScripts: () => ({ data: ref({ items: [] }) }),
  scriptKeys: { detail: (id: string) => ['scripts', 'detail', id] },
}))

vi.mock('@/api/projects', async () => {
  const { ref: vueRef } = await import('vue')
  return { useProjects: () => ({ data: vueRef([]) }) }
})

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>()
  return { ...actual, put: vi.fn(), describeApiError: () => '接口失败' }
})

vi.mock('vue-router', () => ({
  useRoute: () => ({ query: {} }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}))

import RecorderDetailPane from './RecorderDetailPane.vue'

function mountPane() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return mount(RecorderDetailPane, {
    props: { recordingId: 'rec_1' },
    global: { plugins: [[VueQueryPlugin, { queryClient }]] },
  })
}

describe('RecorderDetailPane (mockup 详情)', () => {
  it('renders doc head, four stat buckets, info rows, timeline and event list', () => {
    const wrapper = mountPane()
    const text = wrapper.text()
    expect(text).toContain('登录与搜索')
    expect(text).toContain('草稿')
    expect(text).toContain('事件摘要')
    expect(text).toContain('3 events')
    expect(text).toContain('点击')
    expect(text).toContain('输入')
    expect(text).toContain('滑动')
    expect(text).toContain('等待')
    expect(text).toContain('来源 / 设备')
    expect(text).toContain('镜像录制 · Google Pixel 8')
    expect(text).toContain('1080 × 2400 · 60 fps')
    expect(text).toContain('触控合并')
    expect(text).toContain('时间轴')
    expect(text).toContain('00:00 / 01:04')
    expect(text).toContain('事件列表')
    expect(wrapper.findAll('.rec-step')).toHaveLength(3)
    expect(wrapper.text()).toContain('点击「登录」')
    expect(wrapper.text()).toContain('text=登录')
    expect(wrapper.find('.rec-phone-label').text()).toContain('click · 登录')
    expect(wrapper.find('.rec-phone-shot').exists()).toBe(true)
  })

  it('starts a simulated playhead for recordings without video', async () => {
    const wrapper = mountPane()
    const replay = wrapper.findAll('el-button').find((button) => button.text().includes('回放'))
    expect(replay).toBeTruthy()
    await replay!.trigger('click')
    const pause = wrapper.findAll('el-button').find((button) => button.text().includes('暂停'))
    expect(pause).toBeTruthy()
    await pause!.trigger('click')
    wrapper.unmount()
  })

  it('selects an event row and updates the phone preview', async () => {
    const wrapper = mountPane()
    const rows = wrapper.findAll('.rec-step')
    await rows[1]!.trigger('click')
    expect(wrapper.find('.rec-phone-label').text()).toContain('input')
    expect(wrapper.find('.rec-step.is-current').exists()).toBe(true)
    wrapper.unmount()
  })
})