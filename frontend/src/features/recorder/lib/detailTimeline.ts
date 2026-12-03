// 详情页时间轴：有录屏时用分段内容时间（段间空隙压缩）；没有录屏/录屏不可用时
// 退回事件相对录制起点的墙钟时间，保证时间轴、播放头、事件高亮仍可用。
import type { Recording, RecordingEvent } from '@/types/api'
import { formatElapsedClock } from '@/lib/format'

import {
  buildRecordingTimeline,
  parseRecordingVideoMeta,
  recordingDurationMs,
  type RecordingTimeline,
} from './recordingVideo'
import { eventOffsetMs } from './timelineLink'

export interface RulerMark {
  ms: number
  label: string
  /** 0..100，用于绝对定位。 */
  percent: number
}

/** 有可播放分段 → 内容时间轴；否则事件偏移时间轴（无分段时 events 的 contentMs 全为 0，不能直接用）。 */
export function buildDetailTimeline(recording: Recording | null | undefined, events: RecordingEvent[]): RecordingTimeline {
  const meta = parseRecordingVideoMeta(recording)
  if (meta && meta.segments.length > 0) {
    return buildRecordingTimeline(meta.segments, events)
  }
  const startedAt = recording?.started_at ?? null
  const offsets = events.map((event) => ({ event, contentMs: eventOffsetMs(event.created_at, startedAt) ?? 0 }))
  const lastOffset = offsets.reduce((max, item) => Math.max(max, item.contentMs), 0)
  const wall = recordingDurationMs(recording)
  const totalMs = Math.max(1000, lastOffset + 500, wall ?? 0)
  const points = offsets.map((item) => ({
    event: item.event,
    contentMs: Math.min(totalMs, Math.max(0, item.contentMs)),
    percent: totalMs > 0 ? Math.min(100, Math.max(0, (item.contentMs / totalMs) * 100)) : 0,
    segmentIndex: null,
  }))
  return { segments: [], totalMs, events: points }
}

/** 时间轴刻度：5 个等距标签（00:00 / 00:16 / …）。 */
export function timelineRulerMarks(totalMs: number, count = 5): RulerMark[] {
  const marks: RulerMark[] = []
  const total = Math.max(0, Number(totalMs) || 0)
  const step = Math.max(1, count - 1)
  for (let index = 0; index < count; index += 1) {
    const ms = total === 0 ? 0 : Math.round((total * index) / step)
    marks.push({
      ms,
      label: formatElapsedClock(ms),
      percent: total > 0 ? (ms / total) * 100 : 0,
    })
  }
  return marks
}
