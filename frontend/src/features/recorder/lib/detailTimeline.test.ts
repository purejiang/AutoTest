import { describe, expect, it } from 'vitest'

import type { Recording, RecordingEvent } from '@/types/api'

import { buildDetailTimeline, timelineRulerMarks } from './detailTimeline'

function event(seq: number, seconds: number): RecordingEvent {
  return {
    seq,
    kind: 'tap',
    payload: { x: seq, y: seq },
    confidence: 'high',
    created_at: new Date(Date.UTC(2026, 11, 2, 10, 0, seconds)).toISOString(),
  }
}

const base = {
  id: 'rec_1',
  name: '录制',
  mode: 'web',
  serial: 's',
  status: 'stopped',
  started_at: new Date(Date.UTC(2026, 11, 2, 10, 0, 0)).toISOString(),
  ended_at: new Date(Date.UTC(2026, 11, 2, 10, 1, 4)).toISOString(),
  event_count: 2,
  script_id: null,
  script_name: null,
  meta: null,
  created_at: new Date(Date.UTC(2026, 11, 2, 10, 0, 0)).toISOString(),
} as Recording

describe('buildDetailTimeline', () => {
  it('uses event offsets when there is no recording video', () => {
    const timeline = buildDetailTimeline(base, [event(1, 2), event(2, 10)])
    expect(timeline.segments).toEqual([])
    expect(timeline.totalMs).toBe(64_000)
    expect(timeline.events.map((point) => point.contentMs)).toEqual([2_000, 10_000])
    expect(timeline.events[1]!.percent).toBeCloseTo((10 / 64) * 100, 4)
  })

  it('uses the compressed content timeline when segments exist', () => {
    const withVideo: Recording = {
      ...base,
      meta: {
        video: {
          enabled: true,
          status: 'completed',
          segments: [
            {
              index: 0,
              path: '/a.mp4',
              url: '/artifacts/a.mp4',
              capture_started_at_ms: Date.parse(base.started_at!),
              capture_ended_at_ms: Date.parse(base.started_at!) + 10_000,
              duration_ms: 5_000,
              media_start_ms: 0,
              gap_before_ms: 0,
              screen: [1080, 2400],
            },
          ],
        },
      },
    }
    const timeline = buildDetailTimeline(withVideo, [event(1, 2)])
    expect(timeline.segments).toHaveLength(1)
    expect(timeline.totalMs).toBe(5_000)
    expect(timeline.events[0]!.contentMs).toBeCloseTo(1_000, 0)
  })
})

describe('timelineRulerMarks', () => {
  it('builds five evenly spaced labels', () => {
    expect(timelineRulerMarks(64_000).map((mark) => mark.label)).toEqual([
      '00:00',
      '00:16',
      '00:32',
      '00:48',
      '01:04',
    ])
    expect(timelineRulerMarks(0).map((mark) => mark.percent)).toEqual([0, 0, 0, 0, 0])
  })
})
