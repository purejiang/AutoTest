import { describe, expect, it } from 'vitest'

import { buildBoundaries, findBucket, isoToMs, msToIso } from './buckets'
import { clipWindow, makeSelection, selectionForStep, selectionFromContext, selectionFromCustom, selectionFromStep } from './selection'

const T0 = Date.parse('2026-12-24T00:00:00.000Z')
const T = (s: number) => T0 + s * 1000

describe('sampling buckets', () => {
  it('uses midpoints of adjacent samples and keeps buckets disjoint', () => {
    const boundaries = buildBoundaries([T(5), T(10), T(20)], T(0), T(30))
    expect(boundaries.map((at) => (at - T0) / 1000)).toEqual([0, 7.5, 15, 30])
    expect(findBucket(boundaries, T(5))).toEqual({ start: T(0), end: T(7.5) })
    expect(findBucket(boundaries, T(7.5))).toEqual({ start: T(7.5), end: T(15) })
    expect(findBucket(boundaries, T(29))).toEqual({ start: T(15), end: T(30) })
  })

  it('ignores samples outside the run range and duplicates', () => {
    const boundaries = buildBoundaries([T(-5), T(10), T(10), T(100)], T(0), T(20))
    expect(boundaries.map((at) => (at - T0) / 1000)).toEqual([0, 20])
  })
})

describe('selection windows', () => {
  it('clips to the run range and reports clipped', () => {
    expect(clipWindow(T(-10), T(40), T(0), T(30))).toEqual({
      start: T(0),
      end: T(30),
      clipped: true,
    })
    expect(clipWindow(T(5), T(20), T(0), T(30))).toEqual({
      start: T(5),
      end: T(20),
      clipped: false,
    })
    expect(clipWindow(T(20), T(20), T(0), T(30))).toBeNull()
  })

  it('selects the exact step interval', () => {
    const sel = selectionFromStep(
      { step_id: 's1', started_at: msToIso(T(5)), ended_at: msToIso(T(12)) },
      T(0),
      T(30),
    )
    expect(sel).toEqual({
      start: msToIso(T(5)),
      end: msToIso(T(12)),
      kind: 'step',
      step_id: 's1',
      clipped: false,
    })
  })

  it('builds context and custom windows with half-open semantics', () => {
    const ctx = selectionFromContext(T(10), 3000, T(0), T(30))
    expect(ctx?.kind).toBe('context')
    expect(ctx && isoToMs(ctx.start)).toBe(T(7))
    expect(ctx && isoToMs(ctx.end)).toBe(T(13))

    const custom = selectionFromCustom(T(21), T(50), T(0), T(30))
    expect(custom?.kind).toBe('custom')
    expect(custom?.clipped).toBe(true)
    expect(custom?.end).toBe(msToIso(T(30)))
  })

  it('selectionFromStep / selectionForStep include before_wait in the window [started - before_wait, ended]', () => {
    const step = {
      step_id: 's2',
      started_at: msToIso(T(5)),
      ended_at: msToIso(T(12)),
      timing: { before_wait_ms: 500, exec_ms: 6000, after_wait_ms: 500, exec_ended_at: msToIso(T(11)) },
    }
    const sel = selectionFromStep(step, T(0), T(30))
    expect(sel).toEqual({
      start: msToIso(T(4.5)),
      end: msToIso(T(12)),
      kind: 'step',
      step_id: 's2',
      clipped: false,
    })
    expect(selectionForStep(step, T(0), T(30))).toEqual(sel)
    // 前置等待超出运行起点时按运行范围裁剪并标 clipped
    const clipped = selectionFromStep(
      { ...step, started_at: msToIso(T(0.2)), timing: { ...step.timing, before_wait_ms: 500 } },
      T(0),
      T(30),
    )
    expect(clipped?.start).toBe(msToIso(T(0)))
    expect(clipped?.clipped).toBe(true)
  })

  it('does not create reversed windows', () => {
    expect(makeSelection(T(20), T(10), T(0), T(30), 'custom')).toBeNull()
  })

  it('selectionForStep falls back to ±1.5s context for zero-duration or missing-end steps', () => {
    const zero = selectionForStep(
      { step_id: 's9', started_at: msToIso(T(10)), ended_at: msToIso(T(10)) },
      T(0),
      T(30),
    )
    expect(zero).toEqual({
      start: msToIso(T(8.5)),
      end: msToIso(T(11.5)),
      kind: 'context',
      step_id: 's9',
      clipped: false,
    })
    expect(selectionForStep({ step_id: 's9', started_at: null, ended_at: null }, T(0), T(30))).toBeNull()
  })
})
