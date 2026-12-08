import { describe, expect, it } from 'vitest'

import { scriptPathTimes } from './touchEffectRenderer'

describe('scriptPathTimes', () => {
  it('uses dt_ms as absolute offsets instead of accumulating them', () => {
    expect(
      scriptPathTimes([{ dtMs: 0 }, { dtMs: 40 }, { dtMs: 90 }, { dtMs: 140 }], 300),
    ).toEqual([0, 40, 90, 140])
  })

  it('fills missing timestamps from the previous point', () => {
    expect(scriptPathTimes([{}, {}, {}], 100)).toEqual([0, 100, 200])
  })

  it('keeps timestamps monotonic when a sample is out of order', () => {
    expect(scriptPathTimes([{ dtMs: 0 }, { dtMs: 120 }, { dtMs: 80 }], 100)).toEqual([
      0, 120, 120,
    ])
  })
})
