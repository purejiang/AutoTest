import { describe, expect, it } from 'vitest'

import { eventPayload, formatTimeMs, highlightParts, stepErrorText, timelineEventView } from './format'

describe('timeline format helpers', () => {
  it('highlightParts highlights case-insensitive matches and handles empty query', () => {
    expect(highlightParts('abc', '')).toEqual([{ text: 'abc', match: false }])
    expect(highlightParts('Fatal crash', 'fatal')).toEqual([
      { text: 'Fatal', match: true },
      { text: ' crash', match: false },
    ])
  })

  it('formatTimeMs formats millisecond precision and falls back for invalid input', () => {
    expect(formatTimeMs('2026-12-25T01:46:51.468Z')).toMatch(/^\d{2}:\d{2}:\d{2}\.468$/)
    expect(formatTimeMs(null)).toBe('—')
    expect(formatTimeMs('not-a-date')).toBe('not-a-date')
  })

  it('eventPayload prefers raw object and parses JSON text fallback safely', () => {
    expect(eventPayload({ raw: { step_id: 's1' }, text: '{"step_id":"s2"}' })).toEqual({ step_id: 's1' })
    expect(eventPayload({ text: '{"status":"passed"}' })).toEqual({ status: 'passed' })
    expect(eventPayload({ text: 'plain message' })).toEqual({})
    expect(eventPayload({})).toEqual({})
  })

  it('stepErrorText extracts message or serializes structured errors', () => {
    expect(stepErrorText(null)).toBe('')
    expect(stepErrorText('timeout')).toBe('timeout')
    expect(stepErrorText({ code: 'NOT_FOUND', message: '元素不存在' })).toBe('元素不存在')
    expect(stepErrorText({ code: 'X' })).toContain('"code":"X"')
  })

  it('timelineEventView produces readable label/summary instead of raw JSON text', () => {
    const view = timelineEventView({
      event_type: 'when_result',
      text: '{"met":true,"waited_ms":36,"step_id":"s4"}',
    })
    expect(view.label).toBe('条件结果')
    expect(view.tone).toBe('green')
    expect(timelineEventView({ event_type: 'when_result', raw: { met: false } }).tone).toBe('amber')
    expect(view.summary).toContain('s4')
    expect(view.summary).toContain('36ms')
    expect(view.summary).not.toContain('{')
  })
})
