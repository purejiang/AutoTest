// 录制事件的展示文案（步骤列表与详情共用）：类型标签、目标/坐标、耗时、截图。
import type { RecordingEvent } from '@/types/api'
import { formatDuration } from '@/lib/format'

export type RecordingKindTone = 'blue' | 'violet' | 'cyan' | 'amber' | 'gray'

const KIND_META: Record<string, { label: string; tone: RecordingKindTone }> = {
  tap: { label: '点击 tap', tone: 'blue' },
  long_press: { label: '长按 long_press', tone: 'violet' },
  long_click: { label: '长按 long_click', tone: 'violet' },
  swipe: { label: '滑动 swipe', tone: 'cyan' },
  drag: { label: '拖拽 drag', tone: 'violet' },
  input: { label: '输入 input', tone: 'amber' },
  key: { label: '按键 key', tone: 'amber' },
  app: { label: '应用 app', tone: 'violet' },
}

export function recordingKindMeta(kind: string): { label: string; tone: RecordingKindTone } {
  return KIND_META[kind] ?? { label: kind, tone: 'gray' }
}

function formatPoint(point: { x?: number | null; y?: number | null } | null | undefined): string {
  if (!point) return '—'
  return `(${point.x ?? '?'}, ${point.y ?? '?'})`
}

export function eventTargetText(event: RecordingEvent): string {
  const target = event.payload.node ?? null
  if (!target) return '—'
  if (target.by === 'point') return `point (${target.x ?? '?'}, ${target.y ?? '?'})`
  return `${target.by} = ${target.value ?? ''}`
}

export function eventCoordText(event: RecordingEvent): string {
  const payload = event.payload
  if (payload.from || payload.to) return `${formatPoint(payload.from)} → ${formatPoint(payload.to)}`
  if (payload.x !== undefined || payload.y !== undefined) {
    return `${payload.x ?? '?'}, ${payload.y ?? '?'}`
  }
  return '—'
}

export function eventLocationText(event: RecordingEvent): string {
  const target = eventTargetText(event)
  return target !== '—' ? target : eventCoordText(event)
}

export function eventDurationText(event: RecordingEvent): string | null {
  const duration = event.payload.duration_ms
  return typeof duration === 'number' ? formatDuration(duration) : null
}

export function eventScreenshotUrl(event: RecordingEvent): string | null {
  const value = event.payload.screenshot
  return typeof value === 'string' && value.trim() ? value : null
}

export function eventScreenshotError(event: RecordingEvent): string {
  const value = event.payload.screenshot_error
  return typeof value === 'string' ? value : ''
}
