// 录制事件的展示文案（步骤列表与详情共用）：类型标签、目标/坐标、耗时、截图。
import type { RecordingEvent } from '@/types/api'
import { formatDuration, formatTime } from '@/lib/format'

import { eventOffsetMs, formatOffsetClock } from './timelineLink'

export type RecordingKindTone = 'blue' | 'violet' | 'cyan' | 'amber' | 'gray' | 'green'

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

/**
 * 截图比「本次操作」早多少毫秒（操作前采样帧的年龄）。
 *
 * 截图是后台采样的操作前画面，不是点击瞬间抓的：活跃期约 0.5s 一张，空闲 2s 一张，
 * 所以可能比点击早零点几秒（上限 2.5s，更旧的帧不挂）。返回 null 表示没有该信息（老录制）。
 */
export function eventScreenshotAgeMs(event: RecordingEvent): number | null {
  const value = (event.payload as Record<string, unknown> | null | undefined)?.screenshot_age_ms
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  return Math.round(value)
}

/** 「早 0.6s」/「近实时」文案；null 表示没有截图年龄信息。 */
export function eventScreenshotAgeText(event: RecordingEvent): string | null {
  const age = eventScreenshotAgeMs(event)
  if (age === null) return null
  if (age < 150) return '近实时'
  return `早 ${(age / 1000).toFixed(1)}s`
}

export function eventScreenshotError(event: RecordingEvent): string {
  const value = event.payload.screenshot_error
  return typeof value === 'string' ? value : ''
}

// ---------------------------------------------------------------- master-detail 事件行（mockup 事件列表）

export interface RecordingEventRow {
  event: RecordingEvent
  seq: number
  /** 相对录制起点的 `00:01.2`（无 started_at 时退回墙钟 HH:mm:ss）。 */
  timeText: string
  /** 事件列表里的短标签：CLICK / INPUT / SWIPE / WAIT / LONG / KEY / APP… */
  kindTag: string
  kindTone: RecordingKindTone
  description: string
  /** 行右侧的目标/序号：`text=登录`、`edit-1`、`swipe-2`、`auto`。 */
  meta: string
  /** 手机预览上的角标：`click · 登录`。 */
  frameLabel: string
  lowConfidence: boolean
}

const KIND_TAG: Record<string, { tag: string; tone: RecordingKindTone }> = {
  tap: { tag: 'CLICK', tone: 'blue' },
  click: { tag: 'CLICK', tone: 'blue' },
  long_press: { tag: 'LONG', tone: 'violet' },
  long_click: { tag: 'LONG', tone: 'violet' },
  swipe: { tag: 'SWIPE', tone: 'cyan' },
  drag: { tag: 'DRAG', tone: 'violet' },
  input: { tag: 'INPUT', tone: 'amber' },
  key: { tag: 'KEY', tone: 'amber' },
  app: { tag: 'APP', tone: 'violet' },
  wait: { tag: 'WAIT', tone: 'amber' },
  shell: { tag: 'SHELL', tone: 'gray' },
  assert: { tag: 'ASSERT', tone: 'green' },
  screenshot: { tag: 'SHOT', tone: 'gray' },
  sub_script: { tag: 'SUB', tone: 'violet' },
}

export function eventKindTag(kind: string): { tag: string; tone: RecordingKindTone } {
  return KIND_TAG[String(kind ?? '').trim().toLowerCase()] ?? { tag: String(kind ?? '').toUpperCase() || 'EVENT', tone: 'gray' }
}

function nodeText(event: RecordingEvent): string {
  const payload = (event.payload ?? {}) as RecordingEvent['payload']
  const node = payload.node ?? payload.target ?? null
  if (!node) return ''
  if (node.by === 'point') return node.x !== undefined && node.y !== undefined ? `(${node.x}, ${node.y})` : ''
  return String(node.value ?? '')
}

function swipeDescription(event: RecordingEvent): string {
  const payload = (event.payload ?? {}) as RecordingEvent['payload']
  const from = payload.from
  const to = payload.to
  if (from && to) {
    const dx = Number(to.x) - Number(from.x)
    const dy = Number(to.y) - Number(from.y)
    const distance = Math.round(Math.hypot(dx, dy))
    const action = Math.abs(dy) >= Math.abs(dx) ? (dy < 0 ? '上滑' : '下滑') : dx < 0 ? '左滑' : '右滑'
    return `${action} ${distance}px`
  }
  const text = nodeText(event)
  return text ? `滑动「${text}」` : '滑动'
}

const APP_ACTIONS: Record<string, string> = {
  launch: '启动',
  stop: '停止',
  clear: '清除数据',
  restart: '重启',
}

/** 事件列表的「描述」列：点击「登录」/ 输入「138…」/ 上滑 320px。 */
export function recordingEventDescription(event: RecordingEvent): string {
  const kind = String(event.kind ?? '').trim().toLowerCase()
  const payload = (event.payload ?? {}) as RecordingEvent['payload']
  const text = typeof payload.text === 'string' ? payload.text.trim() : ''
  switch (kind) {
    case 'tap':
    case 'click': {
      const target = nodeText(event)
      if (target) return target === `(${payload.x ?? '?'}, ${payload.y ?? '?'})` ? `点击 ${target}` : `点击「${target}」`
      if (payload.x !== undefined && payload.y !== undefined) return `点击 (${payload.x}, ${payload.y})`
      return '点击'
    }
    case 'long_press':
    case 'long_click': {
      const target = nodeText(event)
      return target ? `长按「${target}」` : '长按'
    }
    case 'swipe':
    case 'drag':
      return swipeDescription(event)
    case 'input':
      return text ? `输入「${text}」` : '输入'
    case 'key':
      return payload.key ? `按键 ${payload.key}` : '按键'
    case 'app': {
      const action = APP_ACTIONS[String(payload.action ?? 'launch')] ?? '启动'
      const pkg = String(payload.package ?? '')
      return pkg ? `${action} ${pkg}` : `${action}应用`
    }
    case 'wait':
      return '等待'
    default: {
      const target = nodeText(event)
      return target || String(event.kind || '事件')
    }
  }
}

/** 事件行右侧的 mono 元信息：`text=登录` / `edit-1` / `swipe-1` / `auto`。 */
export function recordingEventMeta(event: RecordingEvent, counters: Map<string, number>): string {
  const kind = String(event.kind ?? '').trim().toLowerCase()
  const payload = (event.payload ?? {}) as RecordingEvent['payload']
  if (kind === 'input') {
    const next = (counters.get('edit') ?? 0) + 1
    counters.set('edit', next)
    return `edit-${next}`
  }
  if (kind === 'swipe' || kind === 'drag') {
    const next = (counters.get('swipe') ?? 0) + 1
    counters.set('swipe', next)
    return `swipe-${next}`
  }
  if (kind === 'wait') return 'auto'
  if (kind === 'app') return String(payload.package ?? '')
  const node = payload.node ?? payload.target ?? null
  if (node && node.by !== 'point') {
    const prefixes: Record<string, string> = {
      text: 'text',
      text_contains: 'text~',
      resource_id: 'id',
      content_desc: 'desc',
      class_name: 'class',
      xpath: 'xpath',
    }
    return `${prefixes[node.by] ?? node.by}=${node.value ?? ''}`
  }
  if (payload.x !== undefined || payload.y !== undefined) return `${payload.x ?? '?'},${payload.y ?? '?'}`
  if (payload.from && payload.to) {
    return `${payload.from.x ?? '?'},${payload.from.y ?? '?'} → ${payload.to.x ?? '?'},${payload.to.y ?? '?'}`
  }
  return ''
}

/** 手机预览上的角标：`click · 登录`。 */
export function eventFrameLabel(event: RecordingEvent): string {
  const { tag } = eventKindTag(event.kind || '')
  const target = nodeText(event)
  return `${tag.toLowerCase()} · ${target || recordingEventDescription(event)}`
}

/** 事件列表数据：时间/类型/描述/目标 + 每类事件的序号计数。 */
export function buildRecordingEventRows(
  events: ReadonlyArray<RecordingEvent>,
  startedAt: string | null | undefined,
): RecordingEventRow[] {
  const counters = new Map<string, number>()
  return [...events]
    .sort((a, b) => a.seq - b.seq)
    .map((event) => {
      const offset = eventOffsetMs(event.created_at, startedAt)
      const tag = eventKindTag(event.kind || '')
      return {
        event,
        seq: event.seq,
        timeText: offset === null ? formatTime(event.created_at) : formatOffsetClock(offset),
        kindTag: tag.tag,
        kindTone: tag.tone,
        description: recordingEventDescription(event),
        meta: recordingEventMeta(event, counters),
        frameLabel: eventFrameLabel(event),
        lowConfidence: event.confidence === 'low',
      }
    })
}
