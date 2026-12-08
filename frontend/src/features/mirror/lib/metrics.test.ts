import { describe, expect, it } from 'vitest'

import { formatLatencyMs } from './metrics'

describe('formatLatencyMs', () => {
  it('shows a dash when there is no sample', () => {
    expect(formatLatencyMs(undefined)).toBe('— ms')
    expect(formatLatencyMs(null)).toBe('— ms')
    expect(formatLatencyMs(0)).toBe('— ms')
    expect(formatLatencyMs(-3)).toBe('— ms')
    expect(formatLatencyMs(Number.NaN)).toBe('— ms')
  })

  it('keeps one decimal below 10ms so small values are not rounded to zero', () => {
    expect(formatLatencyMs(0.4)).toBe('0.4 ms')
    expect(formatLatencyMs(9.94)).toBe('9.9 ms')
  })

  it('rounds to whole milliseconds from 10ms up', () => {
    expect(formatLatencyMs(10)).toBe('10 ms')
    expect(formatLatencyMs(42.2)).toBe('42 ms')
    expect(formatLatencyMs(120.6)).toBe('121 ms')
  })
})
