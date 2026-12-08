import { describe, expect, it } from 'vitest'

import { FrameLatencyTracker } from './latency'

describe('FrameLatencyTracker', () => {
  it('records and takes the exact arrival time', () => {
    const tracker = new FrameLatencyTracker()
    tracker.record(1000, 10)
    tracker.record(2000, 20)
    expect(tracker.takeReceivedAt(1000)).toBe(10)
    expect(tracker.size).toBe(1)
    expect(tracker.takeReceivedAt(2000)).toBe(20)
    expect(tracker.size).toBe(0)
  })

  it('falls back to an explicit value, then the latest arrival', () => {
    const tracker = new FrameLatencyTracker()
    tracker.record(1000, 10)
    expect(tracker.takeReceivedAt(9999, 7)).toBe(7)
    expect(tracker.takeReceivedAt(9999)).toBe(10)
  })

  it('returns null before any frame and after clear', () => {
    const tracker = new FrameLatencyTracker()
    expect(tracker.takeReceivedAt(1)).toBeNull()
    tracker.record(1, 2)
    tracker.clear()
    expect(tracker.takeReceivedAt(1)).toBeNull()
    expect(tracker.size).toBe(0)
  })

  it('evicts the oldest entries beyond the limit', () => {
    const tracker = new FrameLatencyTracker(2)
    tracker.record(1, 10)
    tracker.record(2, 20)
    tracker.record(3, 30)
    expect(tracker.size).toBe(2)
    expect(tracker.takeReceivedAt(1)).toBe(30) // 已淘汰，回退最近到达时间
    expect(tracker.takeReceivedAt(2)).toBe(20)
    expect(tracker.takeReceivedAt(3)).toBe(30)
  })

  it('ignores non-finite timestamps', () => {
    const tracker = new FrameLatencyTracker()
    tracker.record(Number.NaN, 10)
    tracker.record(Number.POSITIVE_INFINITY, 20)
    expect(tracker.size).toBe(0)
    expect(tracker.takeReceivedAt(1)).toBeNull()
  })
})
