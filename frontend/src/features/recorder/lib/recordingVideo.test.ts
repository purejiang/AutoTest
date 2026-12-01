import { describe, expect, it } from 'vitest'

import type { Recording, RecordingEvent, RecordingVideoSegment } from '@/types/api'

import {
  buildRecordingTimeline,
  formatVideoStatus,
  parseRecordingVideoMeta,
  segmentAtContent,
} from './recordingVideo'

const segments: RecordingVideoSegment[] = [
  {
    index: 0,
    path: '/a.mp4',
    url: '/artifacts/a.mp4',
    size: 10,
    capture_started_at_ms: 1_000_000,
    capture_ended_at_ms: 1_010_000,
    duration_ms: 10_000,
    media_start_ms: 0,
    gap_before_ms: 0,
  },
  {
    index: 1,
    path: '/b.mp4',
    url: '/artifacts/b.mp4',
    size: 20,
    capture_started_at_ms: 1_020_000,
    capture_ended_at_ms: 1_030_000,
    duration_ms: 10_000,
    media_start_ms: 10_000,
    gap_before_ms: 10_000,
  },
]

function event(seq: number, createdAt: string): RecordingEvent {
  return {
    seq,
    kind: 'tap',
    payload: { x: 1, y: 2 },
    confidence: 'high',
    created_at: createdAt,
  }
}

describe('recording video timeline', () => {
  it('maps event wall clock into content time and compresses gaps', () => {
    const middle = buildRecordingTimeline(segments, [
      event(1, new Date(1_005_000).toISOString()),
      event(2, new Date(1_015_000).toISOString()),
      event(3, new Date(1_025_000).toISOString()),
    ])
    expect(middle.totalMs).toBe(20_000)
    expect(middle.events[0].contentMs).toBeCloseTo(5_000, 0)
    expect(middle.events[1].contentMs).toBe(10_000)
    expect(middle.events[2].contentMs).toBeCloseTo(15_000, 0)
    expect(middle.events[1].segmentIndex).toBe(1)
  })

  it('finds the segment/local time for content position', () => {
    const timeline = buildRecordingTimeline(segments, [])
    expect(segmentAtContent(timeline, 0)?.segment.index).toBe(0)
    expect(segmentAtContent(timeline, 9_999)?.localMs).toBe(9_999)
    expect(segmentAtContent(timeline, 10_000)?.segment.index).toBe(1)
    expect(segmentAtContent(timeline, 15_000)?.localMs).toBe(5_000)
    expect(segmentAtContent(timeline, 99_999)?.localMs).toBe(9_999)
  })

  it('parses recording meta defensively', () => {
    const recording = {
      meta: {
        video: {
          enabled: true,
          status: 'completed',
          segments: [
            {
              index: 0,
              path: '/a.mp4',
              url: '/artifacts/a.mp4',
              size: 10,
              duration_ms: 1000,
              media_start_ms: 0,
            },
          ],
        },
      },
    } as unknown as Recording
    const meta = parseRecordingVideoMeta(recording)
    expect(meta?.status).toBe('completed')
    expect(meta?.segments).toHaveLength(1)
    expect(parseRecordingVideoMeta(null)).toBeNull()
    expect(parseRecordingVideoMeta({ meta: { video: { status: 'weird' } } } as unknown as Recording)?.status).toBe('failed')
    expect(formatVideoStatus('disk_full')).toContain('磁盘')
  })
})
