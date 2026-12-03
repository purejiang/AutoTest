import { describe, expect, it } from 'vitest'

import type { Recording, RecordingEvent, RecordingVideoSegment } from '@/types/api'

import {
  buildRecordingTimeline,
  eventPathPoints,
  eventPoint,
  formatVideoStatus,
  parseRecordingVideoMeta,
  recordingDurationMs,
  segmentAtContent,
  videoContentRect,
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

describe('recording path geometry', () => {
  it('computes the letterboxed video content rect', () => {
    const portrait = videoContentRect(600, 440, 1200, 2670)
    expect(portrait.height).toBeCloseTo(440)
    expect(portrait.width).toBeCloseTo((1200 * 440) / 2670)
    expect(portrait.left).toBeCloseTo((600 - portrait.width) / 2)
    expect(portrait.top).toBeCloseTo(0)

    const landscape = videoContentRect(600, 440, 1920, 1080)
    expect(landscape.width).toBeCloseTo(600)
    expect(landscape.height).toBeCloseTo((1080 * 600) / 1920)
    expect(landscape.top).toBeCloseTo((440 - landscape.height) / 2)

    expect(videoContentRect(0, 440, 1200, 2670)).toEqual({ left: 0, top: 0, width: 0, height: 0 })
  })

  it('extracts tap and swipe anchor points', () => {
    const tap = { ...event(1, new Date(1_005_000).toISOString()), payload: { x: 10, y: 20 } }
    expect(eventPoint(tap)).toEqual({ x: 10, y: 20 })

    const swipe = {
      ...event(2, new Date(1_006_000).toISOString()),
      kind: 'swipe',
      payload: {
        from: { x: 1, y: 2 },
        to: { x: 3, y: 4 },
        path: [
          { x: 1, y: 2 },
          { x: 2, y: 3 },
          { x: 3, y: 4 },
        ],
      },
    }
    expect(eventPoint(swipe)).toEqual({ x: 1, y: 2 })
    expect(eventPathPoints(swipe)).toEqual([
      { x: 1, y: 2 },
      { x: 2, y: 3 },
      { x: 3, y: 4 },
    ])

    const noCoords = {
      ...event(3, new Date(1_007_000).toISOString()),
      payload: { x: null, y: null },
    }
    expect(eventPoint(noCoords)).toBeNull()
    expect(eventPathPoints(noCoords)).toEqual([])

    const pointNode = {
      ...event(4, new Date(1_008_000).toISOString()),
      payload: { node: { by: 'point' as const, x: 5, y: 6 } },
    }
    expect(eventPoint(pointNode)).toEqual({ x: 5, y: 6 })
  })

  it('computes the recording wall-clock duration', () => {
    const recording = {
      started_at: '2026-12-02T10:00:00Z',
      ended_at: '2026-12-02T10:12:13Z',
    } as Recording
    expect(recordingDurationMs(recording)).toBe(733_000)
    expect(recordingDurationMs({ ...recording, ended_at: null } as Recording)).toBeNull()
  })
})
