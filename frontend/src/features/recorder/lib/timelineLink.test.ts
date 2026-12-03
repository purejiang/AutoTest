import { describe, expect, it } from 'vitest'

import {
  activePointAt,
  clampPlaybackRate,
  contentMsFromRatio,
  eventOffsetMs,
  formatOffsetClock,
  nearestPoint,
  neighbourPoint,
  ratioFromContent,
  togglePlaybackRate,
} from './timelineLink'

function point(seq: number, contentMs: number) {
  return { event: { seq }, contentMs, percent: contentMs / 10, segmentIndex: 0 }
}

const points = [point(1, 0), point(2, 2_000), point(3, 6_000), point(4, 9_000)]

describe('timelineLink', () => {
  it('picks the latest event the playhead has passed and the nearest event', () => {
    expect(activePointAt(points, 0)?.event.seq).toBe(1)
    expect(activePointAt(points, 5_999)?.event.seq).toBe(2)
    expect(activePointAt(points, 7_000)?.event.seq).toBe(3)
    expect(activePointAt([], 1_000)).toBeNull()

    expect(nearestPoint(points, 2_600)?.event.seq).toBe(2)
    expect(nearestPoint(points, 5_500)?.event.seq).toBe(3)
  })

  it('steps to neighbour events by seq and clamps at the ends', () => {
    expect(neighbourPoint(points, 2, 1)?.event.seq).toBe(3)
    expect(neighbourPoint(points, 2, -1)?.event.seq).toBe(1)
    expect(neighbourPoint(points, 4, 1)).toBeNull()
    expect(neighbourPoint(points, 1, -1)).toBeNull()
    expect(neighbourPoint(points, null, 1)?.event.seq).toBe(1)
    expect(neighbourPoint(points, null, -1)?.event.seq).toBe(4)
  })

  it('maps drag ratio to content time and clamps both directions', () => {
    expect(contentMsFromRatio(0.5, 10_000)).toBe(5_000)
    expect(contentMsFromRatio(-0.4, 10_000)).toBe(0)
    expect(contentMsFromRatio(1.8, 10_000)).toBe(10_000)
    expect(contentMsFromRatio(0.5, 0)).toBe(0)
    expect(ratioFromContent(2_500, 10_000)).toBe(0.25)
    expect(ratioFromContent(20_000, 10_000)).toBe(1)
  })

  it('only allows 1x / 2x and formats event offsets', () => {
    expect(clampPlaybackRate(2)).toBe(2)
    expect(clampPlaybackRate(3)).toBe(1)
    expect(togglePlaybackRate(1)).toBe(2)
    expect(togglePlaybackRate(2)).toBe(1)

    expect(formatOffsetClock(0)).toBe('00:00.0')
    expect(formatOffsetClock(61_400)).toBe('01:01.4')
    expect(formatOffsetClock(3_723_900)).toBe('1:02:03.9')
    expect(formatOffsetClock(null)).toBe('—')

    expect(eventOffsetMs('2026-12-02T10:00:05Z', '2026-12-02T10:00:00Z')).toBe(5_000)
    expect(eventOffsetMs(null, '2026-12-02T10:00:00Z')).toBeNull()
  })
})