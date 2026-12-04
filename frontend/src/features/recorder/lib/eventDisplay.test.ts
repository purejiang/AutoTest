import { describe, expect, it } from 'vitest'

import type { RecordingEvent } from '@/types/api'

import {
  buildRecordingEventRows,
  eventFrameLabel,
  eventKindTag,
  eventScreenshotAgeMs,
  eventScreenshotAgeText,
  recordingEventDescription,
} from './eventDisplay'

function event(overrides: Partial<RecordingEvent> & { seq: number; kind: string }): RecordingEvent {
  return {
    payload: {},
    confidence: 'high',
    created_at: new Date(Date.UTC(2026, 11, 2, 10, 0, 0)).toISOString(),
    ...overrides,
  } as RecordingEvent
}

describe('eventDisplay · 事件行', () => {
  it('maps kinds to the mockup short tags', () => {
    expect(eventKindTag('tap')).toEqual({ tag: 'CLICK', tone: 'blue' })
    expect(eventKindTag('input').tag).toBe('INPUT')
    expect(eventKindTag('swipe').tag).toBe('SWIPE')
    expect(eventKindTag('long_press').tag).toBe('LONG')
    expect(eventKindTag('app').tag).toBe('APP')
    expect(eventKindTag('weird').tag).toBe('WEIRD')
  })

  it('builds readable descriptions', () => {
    expect(
      recordingEventDescription(event({ seq: 1, kind: 'tap', payload: { node: { by: 'text', value: '登录' } } })),
    ).toBe('点击「登录」')
    expect(
      recordingEventDescription(event({ seq: 2, kind: 'input', payload: { text: '1380000' } })),
    ).toBe('输入「1380000」')
    expect(
      recordingEventDescription(
        event({ seq: 3, kind: 'swipe', payload: { from: { x: 100, y: 800 }, to: { x: 100, y: 480 } } }),
      ),
    ).toBe('上滑 320px')
    expect(
      recordingEventDescription(
        event({ seq: 4, kind: 'swipe', payload: { from: { x: 800, y: 100 }, to: { x: 400, y: 100 } } }),
      ),
    ).toBe('左滑 400px')
    expect(
      recordingEventDescription(event({ seq: 5, kind: 'app', payload: { action: 'launch', package: 'com.a' } })),
    ).toBe('启动 com.a')
  })

  it('builds event rows with offset time, per-kind meta counters and frame labels', () => {
    const startedAt = '2026-12-02T10:00:00.000Z'
    const rows = buildRecordingEventRows(
      [
        event({ seq: 1, kind: 'tap', payload: { node: { by: 'text', value: '登录' } }, created_at: '2026-12-02T10:00:01.200Z' }),
        event({ seq: 2, kind: 'input', payload: { text: '138' }, created_at: '2026-12-02T10:00:04.800Z' }),
        event({ seq: 3, kind: 'input', payload: { text: 'pwd' }, created_at: '2026-12-02T10:00:09.400Z' }),
        event({ seq: 4, kind: 'swipe', payload: { from: { x: 1, y: 2 }, to: { x: 3, y: 4 } }, created_at: '2026-12-02T10:00:12.000Z' }),
      ],
      startedAt,
    )
    expect(rows.map((row) => row.timeText)).toEqual(['00:01.2', '00:04.8', '00:09.4', '00:12.0'])
    expect(rows.map((row) => row.kindTag)).toEqual(['CLICK', 'INPUT', 'INPUT', 'SWIPE'])
    expect(rows[0]!.meta).toBe('text=登录')
    expect(rows[1]!.meta).toBe('edit-1')
    expect(rows[2]!.meta).toBe('edit-2')
    expect(rows[3]!.meta).toBe('swipe-1')
    expect(rows[0]!.frameLabel).toBe('click · 登录')
    expect(eventFrameLabel(event({ seq: 9, kind: 'tap', payload: { x: 10, y: 20 } }))).toBe('click · 点击 (10, 20)')
  })
})

describe('eventDisplay · 截图年龄（操作前采样帧）', () => {
  it('reads screenshot_age_ms and formats it', () => {
    const recent = event({ seq: 1, kind: 'tap', payload: { screenshot_age_ms: 60 } })
    const older = event({ seq: 2, kind: 'tap', payload: { screenshot_age_ms: 640 } })
    expect(eventScreenshotAgeMs(recent)).toBe(60)
    expect(eventScreenshotAgeText(recent)).toBe('近实时')
    expect(eventScreenshotAgeMs(older)).toBe(640)
    expect(eventScreenshotAgeText(older)).toBe('早 0.6s')
  })

  it('returns null when the field is missing or invalid (old recordings)', () => {
    expect(eventScreenshotAgeMs(event({ seq: 1, kind: 'tap' }))).toBeNull()
    expect(eventScreenshotAgeText(event({ seq: 1, kind: 'tap' }))).toBeNull()
    expect(
      eventScreenshotAgeMs(event({ seq: 1, kind: 'tap', payload: { screenshot_age_ms: 'nope' } })),
    ).toBeNull()
    expect(
      eventScreenshotAgeMs(event({ seq: 1, kind: 'tap', payload: { screenshot_age_ms: -5 } })),
    ).toBeNull()
  })
})
