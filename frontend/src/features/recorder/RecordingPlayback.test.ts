import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { Recording, RecordingEvent } from '@/types/api'

import RecordingPlayback from './RecordingPlayback.vue'

const recording = {
  id: 'rec_1',
  name: '测试录制',
  mode: 'web',
  serial: 's',
  status: 'stopped',
  started_at: '2026-11-30T10:00:00+08:00',
  ended_at: '2026-11-30T10:00:10+08:00',
  event_count: 2,
  script_id: null,
  script_name: null,
  meta: {
    video: {
      enabled: true,
      status: 'completed',
      error: null,
      started_at_ms: 1_000,
      segment_seconds: 170,
      max_minutes: 0,
      min_free_mb: 500,
      total_bytes: 100,
      segments: [
        {
          index: 0,
          path: '/a.mp4',
          url: '/artifacts/a.mp4',
          size: 100,
          capture_started_at_ms: 1_000_000,
          capture_ended_at_ms: 1_010_000,
          duration_ms: 10_000,
          media_start_ms: 0,
          gap_before_ms: 0,
        },
      ],
    },
  },
  created_at: '2026-11-30T10:00:00+08:00',
} as Recording

const events: RecordingEvent[] = [
  {
    seq: 1,
    kind: 'tap',
    payload: { x: 10, y: 20 },
    confidence: 'high',
    created_at: new Date(1_005_000).toISOString(),
  },
  {
    seq: 2,
    kind: 'swipe',
    payload: { from: { x: 1, y: 2 }, to: { x: 3, y: 4 } },
    confidence: 'medium',
    created_at: new Date(1_008_000).toISOString(),
  },
]

describe('RecordingPlayback', () => {
  it('renders video, content ticks and exposes seek', async () => {
    const wrapper = mount(RecordingPlayback, {
      props: { recording, events, selectedSeq: 1 },
      global: { stubs: { 'el-button': { template: '<button><slot /></button>' } } },
    })
    expect(wrapper.find('.playback-video').exists()).toBe(true)
    expect(wrapper.findAll('.event-tick')).toHaveLength(2)
    expect(wrapper.find('.event-tick.selected').exists()).toBe(true)
    expect(wrapper.text()).toContain('视频回放')
    ;(wrapper.vm as unknown as { seekToSeq: (seq: number) => void }).seekToSeq(2)
    expect(wrapper.emitted('select-event')).toBeUndefined()
  })

  it('toggles 1x/2x playback rate', async () => {
    const wrapper = mount(RecordingPlayback, {
      props: { recording, events, selectedSeq: 1 },
      global: { stubs: { 'el-button': { template: '<button><slot /></button>' } } },
    })
    let rates = wrapper.findAll('.rate-btn')
    expect(rates).toHaveLength(2)
    expect(rates[0].classes()).toContain('active')
    await rates[1].trigger('click')
    rates = wrapper.findAll('.rate-btn')
    expect(rates[1].classes()).toContain('active')
    expect(rates[0].classes()).not.toContain('active')
  })

  it('falls back to coordinate map without segments', () => {
    const noVideo = {
      ...recording,
      meta: {
        video: {
          enabled: true,
          status: 'skipped',
          error: '设备没有 screenrecord',
          segments: [],
        },
      },
    } as Recording
    const wrapper = mount(RecordingPlayback, {
      props: { recording: noVideo, events },
      global: { stubs: { 'el-button': { template: '<button><slot /></button>' } } },
    })
    expect(wrapper.find('.event-map').exists()).toBe(true)
    expect(wrapper.text()).toContain('坐标示意')
    expect(wrapper.findAll('.map-mark')).toHaveLength(2)
  })
})
