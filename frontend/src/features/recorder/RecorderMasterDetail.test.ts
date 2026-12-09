import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { mount } from '@vue/test-utils'
import { ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'

import type { Recording, RecordingEvent } from '@/types/api'

const routerMock = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }))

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

const event: RecordingEvent = {
  seq: 1,
  kind: 'tap',
  payload: { node: { by: 'text', value: '登录' } },
  confidence: 'high',
  created_at: new Date(Date.now() - 62_800).toISOString(),
}

vi.mock('@/api/recordings', () => ({
  useRecordings: () => ({
    data: ref({ items: [recording], total: 1 }),
    isLoading: ref(false),
    isError: ref(false),
    error: ref(null),
    refetch: vi.fn(async () => undefined),
  }),
  useRecording: () => ({
    data: ref(recording),
    isLoading: ref(false),
    isError: ref(false),
    error: ref(null),
    refetch: vi.fn(async () => undefined),
  }),
  useRecordingEvents: () => ({
    data: ref({ items: [event], total: 1 }),
    isError: ref(false),
    error: ref(null),
    refetch: vi.fn(async () => undefined),
  }),
  useDeleteRecording: () => ({ mutate: vi.fn() }),
  useDeleteRecordingVideo: () => ({ mutate: vi.fn() }),
  useDeleteRecordingEvent: () => ({ mutate: vi.fn() }),
  useBulkDeleteRecordingEvents: () => ({ mutateAsync: vi.fn(), isPending: ref(false) }),
  useBulkDeleteRecordings: () => ({ mutateAsync: vi.fn(), isPending: ref(false) }),
  useConvertRecording: () => ({ mutateAsync: vi.fn(), isPending: ref(false) }),
  useCreateRecording: () => ({ mutateAsync: vi.fn(), isPending: ref(false) }),
}))

vi.mock('@/api/devices', () => ({
  useDevices: () => ({
    data: ref([{ serial: 'adb-1', brand: 'Google', model: 'Pixel 8' }]),
    isLoading: ref(false),
    isError: ref(false),
    error: ref(null),
  }),
}))

vi.mock('@/api/settings', () => ({
  useSettings: () => ({ data: ref({ effective: {} }) }),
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
  useRouter: () => routerMock,
}))

import RecorderMasterDetail from './RecorderMasterDetail.vue'

function mountMaster(props: Record<string, unknown> = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return mount(RecorderMasterDetail, {
    props,
    global: { plugins: [[VueQueryPlugin, { queryClient }]] },
  })
}

describe('RecorderMasterDetail', () => {
  it('renders the mockup page head, tabs, draft cards and the empty detail state', () => {
    const wrapper = mountMaster()
    const text = wrapper.text()
    expect(text).toContain('录制')
    expect(text).toContain('1 段草稿')
    expect(text).toContain('已转换 0 段')
    expect(text).toContain('全部')
    expect(text).toContain('草稿')
    expect(text).toContain('已转换')
    expect(wrapper.findAll('.recrow')).toHaveLength(1)
    expect(text).toContain('登录与搜索')
    expect(text).toContain('3 事件')
    expect(text).toContain('1m 04s')
    expect(text).toContain('Google Pixel 8')
    expect(text).toContain('选择一段录制')
    expect(wrapper.find('.rec-dochead').exists()).toBe(false)
  })

  it('selects a draft in place and renders the detail pane', async () => {
    const wrapper = mountMaster()
    await wrapper.find('.recrow').trigger('click')
    expect(routerMock.replace).not.toHaveBeenCalled()
    expect(wrapper.find('.rec-dochead').exists()).toBe(true)
    expect(wrapper.find('.rec-dochead').text()).toContain('登录与搜索')
    expect(wrapper.find('.rec-dochead').text()).toContain('转为脚本')
    expect(wrapper.findAll('.rec-step')).toHaveLength(1)
  })

  it('deep links /recorder/:id with the matching card active', () => {
    const wrapper = mountMaster({ recordingId: 'rec_1' })
    expect(wrapper.find('.recrow').classes()).toContain('is-active')
    expect(wrapper.find('.rec-dochead').exists()).toBe(true)
  })

  it('toggles batch-delete management mode', async () => {
    const wrapper = mountMaster()
    await wrapper.find('.rec-list-tool').trigger('click')
    expect(wrapper.text()).toContain('已选 0')
    expect(wrapper.findAll('.recrow-check')).toHaveLength(1)
  })
})