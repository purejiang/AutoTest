import { describe, expect, it } from 'vitest'

import {
  CONSOLE_LEFT_MAX,
  CONSOLE_LEFT_MIN,
  CONSOLE_RIGHT_MAX,
  CONSOLE_RIGHT_MIN,
  clampWidth,
  defaultConsoleWidths,
  leftWidthLimits,
  parseStoredWidth,
  rightWidthLimits,
} from './consoleLayout'

describe('consoleLayout', () => {
  it('matches the console CSS breakpoints for default widths', () => {
    expect(defaultConsoleWidths(1600)).toEqual({ left: 236, right: 384 })
    expect(defaultConsoleWidths(1440)).toEqual({ left: 218, right: 352 })
    expect(defaultConsoleWidths(1240)).toEqual({ left: 206, right: 330 })
    expect(defaultConsoleWidths(1024)).toEqual({ left: 206, right: 330 })
  })

  it('limits left width while keeping room for the mirror stage', () => {
    // 1200 - 384 - 360 = 456，超过左栏上限 420 → 420
    expect(leftWidthLimits(1200, 384)).toEqual({ min: CONSOLE_LEFT_MIN, max: CONSOLE_LEFT_MAX })
    // 1000 - 384 - 360 = 256
    expect(leftWidthLimits(1000, 384)).toEqual({ min: CONSOLE_LEFT_MIN, max: 256 })
    // 极窄时上限不低于最小值，避免 min > max
    expect(leftWidthLimits(700, 384)).toEqual({ min: CONSOLE_LEFT_MIN, max: CONSOLE_LEFT_MIN })
    expect(leftWidthLimits(0, 384)).toEqual({ min: CONSOLE_LEFT_MIN, max: CONSOLE_LEFT_MAX })
  })

  it('limits right width and releases reserved left space in compact layout', () => {
    expect(rightWidthLimits(1600, 300, true)).toEqual({ min: CONSOLE_RIGHT_MIN, max: CONSOLE_RIGHT_MAX })
    // 1200 - 300 - 360 = 540
    expect(rightWidthLimits(1200, 300, true)).toEqual({ min: CONSOLE_RIGHT_MIN, max: 540 })
    // ≤1080 左栏隐藏：1200 - 0 - 360 = 840 → 上限 620（同样够用，换更窄容器验证）
    expect(rightWidthLimits(900, 300, false)).toEqual({ min: CONSOLE_RIGHT_MIN, max: 540 })
    expect(rightWidthLimits(600, 300, false)).toEqual({ min: CONSOLE_RIGHT_MIN, max: CONSOLE_RIGHT_MIN })
  })

  it('clamps and rounds widths; rejects bad stored values', () => {
    expect(clampWidth(123.4, { min: 100, max: 200 })).toBe(123)
    expect(clampWidth(50, { min: 100, max: 200 })).toBe(100)
    expect(clampWidth(500, { min: 100, max: 200 })).toBe(200)
    expect(clampWidth(Number.NaN, { min: 100, max: 200 })).toBe(100)
    expect(parseStoredWidth('320')).toBe(320)
    expect(parseStoredWidth('320.6')).toBe(321)
    expect(parseStoredWidth('0')).toBeNull()
    expect(parseStoredWidth('-10')).toBeNull()
    expect(parseStoredWidth('abc')).toBeNull()
    expect(parseStoredWidth(null)).toBeNull()
  })
})
