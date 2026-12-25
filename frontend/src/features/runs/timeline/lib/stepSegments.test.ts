import { describe, expect, it } from 'vitest'

import type { TimelineStep } from '../types'
import { buildStepLanes, execWindowMs, stepFullWindowMs, stepSegments } from './stepSegments'

function T(sec: number): string {
  return new Date(Date.UTC(2026, 11, 24, 0, 0, 0) + sec * 1000).toISOString()
}

function step(overrides: Partial<TimelineStep> = {}): TimelineStep {
  return {
    step_result_id: 1,
    step_id: 's1',
    name: '步骤',
    type: 'click',
    status: 'passed',
    node_address: '',
    started_at: T(2),
    ended_at: T(5),
    duration_ms: 2000,
    timing: {
      before_wait_ms: 500,
      exec_ms: 2000,
      after_wait_ms: 1000,
      exec_ended_at: T(4),
    },
    error: null,
    ...overrides,
  }
}

describe('stepFullWindowMs & stepSegments ([before_start, after_end] aligned)', () => {
  it('full window starts at before_wait start and ends at ended_at; segments tile it exactly', () => {
    expect(stepFullWindowMs(step())).toEqual({ startMs: Date.parse(T(1.5)), endMs: Date.parse(T(5)) })
    const segs = stepSegments(step())
    expect(segs).toEqual([
      { kind: 'before', startMs: Date.parse(T(1.5)), endMs: Date.parse(T(2)) },
      { kind: 'exec', startMs: Date.parse(T(2)), endMs: Date.parse(T(4)) },
      { kind: 'after', startMs: Date.parse(T(4)), endMs: Date.parse(T(5)) },
    ])
    const layout = buildStepLanes([step()])
    expect(layout.items[0].leftMs).toBe(Date.parse(T(1.5)))
    expect(layout.items[0].rightMs).toBe(Date.parse(T(5)))
  })

  it('uses [started_at, ended_at] when there is no timing or before_wait_ms is 0', () => {
    const noBefore = step({
      timing: { before_wait_ms: 0, exec_ms: 2000, after_wait_ms: 1000, exec_ended_at: T(4) },
    })
    expect(stepFullWindowMs(noBefore)).toEqual({ startMs: Date.parse(T(2)), endMs: Date.parse(T(5)) })
    expect(stepSegments(noBefore)).toEqual([
      { kind: 'exec', startMs: Date.parse(T(2)), endMs: Date.parse(T(4)) },
      { kind: 'after', startMs: Date.parse(T(4)), endMs: Date.parse(T(5)) },
    ])
  })

  it('keeps segments contiguous and inside window for failed step (after=0) and dirty exec_ended_at', () => {
    const failed = step({
      status: 'failed',
      started_at: T(2),
      ended_at: T(2.2),
      timing: { before_wait_ms: 500, exec_ms: 200, after_wait_ms: 0, exec_ended_at: T(2.2) },
    })
    expect(stepSegments(failed)).toEqual([
      { kind: 'before', startMs: Date.parse(T(1.5)), endMs: Date.parse(T(2)) },
      { kind: 'exec', startMs: Date.parse(T(2)), endMs: Date.parse(T(2.2)) },
    ])
    const dirty = step({
      ended_at: T(3),
      timing: { before_wait_ms: 1000, exec_ms: 2000, after_wait_ms: 0, exec_ended_at: T(9) },
    })
    const segs = stepSegments(dirty)
    expect(segs[0]).toEqual({ kind: 'before', startMs: Date.parse(T(1)), endMs: Date.parse(T(2)) })
    expect(segs[segs.length - 1]!.endMs).toBe(Date.parse(T(3)))
  })

  it('falls back to single full band for legacy runs without timing', () => {
    const legacy = step({ timing: null })
    expect(execWindowMs(legacy)).toBeNull()
    const layout = buildStepLanes([legacy])
    expect(layout.items[0].leftMs).toBe(Date.parse(T(2)))
    expect(layout.items[0].rightMs).toBe(Date.parse(T(5)))
    expect(layout.items[0].segments).toEqual([
      { kind: 'exec', startMs: Date.parse(T(2)), endMs: Date.parse(T(5)) },
    ])
  })

  it('assigns overlapping full windows to separate lanes and caps lane count', () => {
    const parent = step({ step_result_id: 1, step_id: 'parent', started_at: T(0), ended_at: T(10), timing: null })
    const child = step({ step_result_id: 2, step_id: 'child', started_at: T(2), ended_at: T(4), timing: null })
    const next = step({ step_result_id: 3, step_id: 'next', started_at: T(11), ended_at: T(12), timing: null })
    const layout = buildStepLanes([parent, child, next])
    expect(layout.laneCount).toBe(2)
    const lanes = Object.fromEntries(layout.items.map((item) => [item.step.step_id, item.lane]))
    expect(lanes.parent).toBe(0)
    expect(lanes.child).toBe(1)
    expect(lanes.next).toBe(0)
  })
})
