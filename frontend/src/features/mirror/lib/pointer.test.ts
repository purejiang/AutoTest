import { describe, expect, it } from 'vitest'

import { parseCropRect, parsePointerEvent } from './pointer'

describe('parseCropRect', () => {
  it('accepts four finite numbers and rejects malformed input', () => {
    expect(parseCropRect([0, 0, 1080, 2400])).toEqual([0, 0, 1080, 2400])
    expect(parseCropRect('x')).toBeUndefined()
    expect(parseCropRect([0, 0, 1])).toBeUndefined()
    expect(parseCropRect([0, 0, Number.NaN, 1])).toBeUndefined()
  })
})

describe('parsePointerEvent', () => {
  it('parses tap/long press and clamps coordinates', () => {
    expect(parsePointerEvent({ action: 'tap', nx: 0.5, ny: 1.2, step_id: 's3' })).toEqual({
      source: 'run',
      action: 'tap',
      stepId: 's3',
      nx: 0.5,
      ny: 1,
      durationMs: undefined,
    })
    expect(
      parsePointerEvent({ action: 'long_press', nx: 0.2, ny: 0.3, duration_ms: 800 }),
    ).toMatchObject({ action: 'long_press', nx: 0.2, ny: 0.3, durationMs: 800 })
  })

  it('parses swipe paths and drops invalid points', () => {
    const event = parsePointerEvent({
      action: 'swipe',
      from: { nx: 0.1, ny: 0.2 },
      to: { nx: 0.3, ny: 0.4 },
      duration_ms: 300,
      path: [
        { nx: 0.1, ny: 0.2, dt_ms: 0 },
        { nx: 'bad', ny: 0.2 },
        { nx: 0.3, ny: 0.4, dt_ms: 300 },
      ],
    })
    expect(event).toMatchObject({
      action: 'swipe',
      from: { nx: 0.1, ny: 0.2 },
      to: { nx: 0.3, ny: 0.4 },
      durationMs: 300,
    })
    expect(event?.path).toHaveLength(2)
    expect(event?.path?.[1]).toEqual({ nx: 0.3, ny: 0.4, dtMs: 300 })
  })

  it('rejects unknown actions and missing geometry', () => {
    expect(parsePointerEvent({ action: 'bogus', nx: 0.5, ny: 0.5 })).toBeNull()
    expect(parsePointerEvent({ action: 'tap' })).toBeNull()
    expect(parsePointerEvent({ action: 'swipe', from: { nx: 0.1, ny: 0.2 } })).toBeNull()
  })
})
