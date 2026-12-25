import { describe, expect, it } from 'vitest'

import { buildBoundaries, findBucket, isoToMs, msToIso } from './buckets'
import { clipWindow, makeSelection, selectionFromContext, selectionFromCustom, selectionFromStep } from './selection'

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

  it('does not create reversed windows', () => {
    expect(makeSelection(T(20), T(10), T(0), T(30), 'custom')).toBeNull()
  })
})
