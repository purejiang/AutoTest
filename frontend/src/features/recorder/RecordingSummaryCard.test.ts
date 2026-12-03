import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { Recording, RecordingEvent, RecordingVideoMeta, Script } from '@/types/api'

import RecordingSummaryCard from './RecordingSummaryCard.vue'

const recording = {
  id: 'rec_1',
  name: '测试录制',
  mode: 'physical',
  serial: 'adb-123',
  status: 'stopped',
  started_at: '2026-12-02T10:00:00Z',
  ended_at: '2026-12-02T10:12:13Z',
  event_count: 3,
  script_id: 'script-b',
  script_name: '脚本B',
  meta: {
    dropped_while_paused: 2,
    screen: [1200, 2670],
    touch_device_name: 'synaptics',
    touch_device: '/dev/input/event7',
  },
  created_at: '2026-12-02T10:00:00Z',
} as Recording

function event(seq: number, screenshot: string | null): RecordingEvent {
  return {
    seq,
    kind: 'tap',
    payload: { x: seq, y: seq, screenshot },
    confidence: 'high',
    created_at: '2026-12-02T10:00:01Z',
  }
}

const events = [event(1, '/artifacts/1.jpg'), event(2, null), event(3, '/artifacts/3.jpg')]
const scripts = [
  { id: 'script-a', name: '脚本A', step_count: 10, created_at: '2026-12-02T10:10:00Z' },
  { id: 'script-b', name: '脚本B', step_count: 20, created_at: '2026-12-02T10:12:00Z' },
] as Script[]

const videoMeta = {
  enabled: true,
  status: 'completed',
  error: null,
  started_at_ms: 1,
  segment_seconds: 170,
  max_minutes: 0,
  min_free_mb: 500,
  total_bytes: 1024 * 1024,
  segments: [
    {
      index: 0,
      path: '/a.mp4',
      url: '/artifacts/a.mp4',
      size: 1024 * 1024,
      capture_started_at_ms: 1,
      capture_ended_at_ms: 2,
      duration_ms: 733_000,
      media_start_ms: 0,
      gap_before_ms: 0,
      screen: [1200, 2670],
      video_screen: [574, 1280],
    },
  ],
} as RecordingVideoMeta

const statusTagStub = {
  props: ['tone'],
  template: '<span class="status-tag"><slot /></span>',
}

function mountCard(props: Record<string, unknown> = {}) {
  return mount(RecordingSummaryCard, {
    props: { recording, events, scripts, deviceLabel: 'Xiaomi 23127PN0CC', videoMeta, ...props },
    global: { stubs: { StatusTag: statusTagStub } },
  })
}

describe('RecordingSummaryCard', () => {
  it('shows complete summary fields and the video metadata', () => {
    const wrapper = mountCard()
    const text = wrapper.text()
    expect(text).toContain('事件数')
    expect(text).toContain('2 / 3')
    expect(text).toContain('12:13')
    expect(text).toContain('Xiaomi 23127PN0CC · adb-123')
    expect(text).toContain('574×1280')
    expect(text).toContain('1.00 MB')
    expect(text).toContain('暂停丢弃')
    expect(text).toContain('2 个事件')
    expect(text).toContain('synaptics')
  })

  it('renders the associated scripts as a list and marks the latest', () => {
    const wrapper = mountCard()
    const rows = wrapper.findAll('.script-row')
    expect(rows).toHaveLength(2)
    expect(rows[0].text()).toContain('脚本A')
    expect(rows[0].text()).toContain('10 步')
    expect(rows[1].classes()).toContain('latest')
    expect(rows[1].text()).toContain('最新')
    void rows[0].trigger('click')
    expect(wrapper.emitted('open-script')?.[0]).toEqual(['script-a'])
  })

  it('shows an empty state when there are no scripts', () => {
    const wrapper = mountCard({ scripts: [], recording: { ...recording, script_id: null } })
    expect(wrapper.findAll('.script-row')).toHaveLength(0)
    expect(wrapper.text()).toContain('尚未生成')
  })
})
