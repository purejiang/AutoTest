import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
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

function mountPlayer(props: Record<string, unknown> = {}) {
  return mount(RecordingPlayback, {
    props: { recording, events, selectedSeq: 1, ...props },
    global: { stubs: { 'el-button': { template: '<button><slot /></button>' } } },
  })
}

describe('RecordingPlayback', () => {
  it('renders the video player and transport controls', () => {
    const wrapper = mountPlayer()
    expect(wrapper.find('.playback-video').exists()).toBe(true)
    expect(wrapper.find('.player-play').exists()).toBe(true)
    expect(wrapper.text()).toContain('上一事件')
    expect(wrapper.text()).toContain('下一事件')
    expect(wrapper.text()).toContain('下载本段')
  })

  it('emits content progress and selects events through exposed seek', async () => {
    const wrapper = mountPlayer({ contentMs: 0 })
    const video = wrapper.find('.playback-video').element as HTMLVideoElement
    Object.defineProperty(video, 'currentTime', { value: 3, writable: true, configurable: true })
    await wrapper.find('.playback-video').trigger('timeupdate')
    const progress = wrapper.emitted('update:contentMs')?.at(-1)?.[0] as number
    expect(progress).toBeGreaterThan(2_500)
    ;(wrapper.vm as unknown as { seekToSeq: (seq: number) => void }).seekToSeq(2)
    expect(wrapper.emitted('select-event')?.[0]).toEqual([2])
  })

  it('applies the external playback rate to the video element', async () => {
    const wrapper = mountPlayer({ speed: 2 })
    await nextTick()
    expect((wrapper.find('.playback-video').element as HTMLVideoElement).playbackRate).toBe(2)
  })

  it('falls back to the coordinate map without playable segments', () => {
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
    const wrapper = mountPlayer({ recording: noVideo })
    expect(wrapper.find('.event-map').exists()).toBe(true)
    expect(wrapper.text()).toContain('坐标示意')
    expect(wrapper.findAll('.map-mark')).toHaveLength(2)
  })
})