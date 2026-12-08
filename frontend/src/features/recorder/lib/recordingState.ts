// 录制列表/摘要的纯展示逻辑：行状态（录制中 / 草稿 / 已生成脚本）、时长文案、
// 事件类型计数、录屏不可用时的降级说明、master-detail 摘要行。
import dayjs from 'dayjs'

import type { Recording, RecordingEvent } from '@/types/api'

import { parseRecordingVideoMeta, recordingDurationMs } from './recordingVideo'
import { formatElapsedClock } from '@/lib/format'

export type RecordingRowStateKey = 'recording' | 'paused' | 'draft' | 'converted'

export interface RecordingRowState {
  key: RecordingRowStateKey
  label: string
  tone: 'red' | 'amber' | 'gray' | 'green'
}

/** 列表行状态：录制中/已暂停按服务端状态；已停止里再看是否已生成脚本。 */
export function recordingRowState(recording: Pick<Recording, 'status' | 'script_id'>): RecordingRowState {
  if (recording.status === 'recording') return { key: 'recording', label: '录制中', tone: 'red' }
  if (recording.status === 'paused') return { key: 'paused', label: '已暂停', tone: 'amber' }
  if (recording.script_id) return { key: 'converted', label: '已生成脚本', tone: 'green' }
  return { key: 'draft', label: '草稿', tone: 'gray' }
}

/** 录制时长：进行中不猜，显示"进行中"；已停止用墙钟时长。 */
export function recordingDurationText(recording: Recording): string {
  if (recording.status === 'recording' || recording.status === 'paused') {
    return recording.status === 'paused' ? '已暂停' : '进行中'
  }
  const ms = recordingDurationMs(recording)
  return ms === null ? '—' : formatElapsedClock(ms)
}

export const RECORDING_KIND_ORDER = ['tap', 'long_press', 'swipe', 'input', 'app', 'key'] as const

const KIND_LABEL: Record<string, string> = {
  tap: '点击',
  click: '点击',
  long_press: '长按',
  long_click: '长按',
  swipe: '滑动',
  drag: '滑动',
  input: '输入',
  app: '应用',
  key: '按键',
}

export interface RecordingKindCount {
  key: string
  label: string
  count: number
}

/**
 * 事件类型计数（摘要卡片与列表用）。
 * 按常见类型固定顺序输出，未知类型归入「其他」；只返回 count > 0 的项。
 */
export function recordingKindCounts(events: ReadonlyArray<Pick<RecordingEvent, 'kind'>>): RecordingKindCount[] {
  const counts = new Map<string, number>()
  for (const event of events) {
    const kind = String(event.kind ?? '').trim().toLowerCase()
    if (!kind) continue
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }
  const result: RecordingKindCount[] = []
  for (const kind of RECORDING_KIND_ORDER) {
    const count = counts.get(kind) ?? 0
    const label = KIND_LABEL[kind] ?? kind
    if (count > 0 && !result.some((item) => item.label === label)) {
      result.push({ key: kind, label, count })
    }
    counts.delete(kind)
  }
  let other = 0
  for (const count of counts.values()) other += count
  if (other > 0) result.push({ key: 'other', label: '其他', count: other })
  return result
}

export interface VideoFallbackNotice {
  severity: 'info' | 'warning' | 'danger'
  title: string
  description: string
}

/**
 * 无 screenrecord / 录屏失败的降级说明（沿用 meta.video.status）。
 * 视频不可用只影响回放，不打断事件录制；返回 null 表示无需提示。
 */
export function videoFallbackNotice(recording: Recording | null | undefined): VideoFallbackNotice | null {
  const meta = parseRecordingVideoMeta(recording)
  if (!meta) return null
  const hasSegments = meta.segments.length > 0
  const error = (meta.error ?? '').trim()
  switch (meta.status) {
    case 'skipped':
      return {
        severity: 'warning',
        title: '设备不支持录屏（无 screenrecord）',
        description:
          '这台设备缺少系统录屏能力，事件录制与转脚本不受影响；回放区显示事件坐标示意。' +
          (error ? `（${error}）` : ''),
      }
    case 'disabled':
      return {
        severity: 'info',
        title: '本次录制未开启录屏',
        description: '只记录了操作事件；停止后仍可回放事件路径并转成脚本。',
      }
    case 'failed':
      return {
        severity: 'warning',
        title: '录屏失败，事件录制继续',
        description: error || '视频文件不可用，停止后仍可用事件坐标示意图回放并转脚本。',
      }
    case 'disk_full':
      return {
        severity: 'warning',
        title: '磁盘空间不足，录屏已停止',
        description: hasSegments
          ? '已保留可播放的分段；事件录制继续，不影响转脚本。'
          : '没有可播放的分段；事件录制继续，不影响转脚本。',
      }
    case 'capped':
      return {
        severity: 'info',
        title: '录屏达到时长上限',
        description: hasSegments
          ? '已保留达到上限前的分段；后续事件仍会记录。'
          : '录屏已停止，事件录制继续。',
      }
    case 'deleted':
      return {
        severity: 'info',
        title: '录屏文件已删除',
        description: '事件与脚本关联仍然保留；回放区改用事件坐标示意。',
      }
    default:
      return null
  }
}
// ---------------------------------------------------------------- master-detail / mockup 摘要

function formatSpan(ms: number): string {
  const total = Math.max(0, Math.round(ms))
  const minutes = Math.floor(total / 60_000)
  const seconds = Math.floor((total % 60_000) / 1000)
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`
}

/** 草稿卡片的短时长：`1m 04s` / 进行中 / 已暂停。 */
export function recordingDurationShort(recording: Recording): string {
  if (recording.status === 'recording') return '进行中'
  if (recording.status === 'paused') return '已暂停'
  const ms = recordingDurationMs(recording)
  return ms === null ? '—' : formatSpan(ms)
}

/** 草稿卡片的日期：今天 / 昨天 / MM-DD，后接 HH:mm。 */
export function recordingDateLabel(value: string | null | undefined, now: number = Date.now()): string {
  if (!value) return '—'
  const date = dayjs(value)
  if (!date.isValid()) return String(value)
  const today = dayjs(now).startOf('day')
  const day = date.startOf('day')
  const diff = day.diff(today, 'day')
  const clock = date.format('HH:mm')
  if (diff === 0) return `今天 ${clock}`
  if (diff === -1) return `昨天 ${clock}`
  return `${date.format('MM-DD')} ${clock}`
}

export interface RecordingStat {
  key: 'click' | 'input' | 'swipe' | 'wait' | string
  label: string
  count: number
}

const CLICK_KINDS = new Set(['tap', 'click', 'long_press', 'long_click'])
const INPUT_KINDS = new Set(['input', 'key'])
const SWIPE_KINDS = new Set(['swipe', 'drag'])
const WAIT_KINDS = new Set(['wait'])

/**
 * 事件摘要四统计块：点击 / 输入 / 滑动 / 等待（固定顺序、固定四项）。
 * 其它类型（app/shell/assert…）追加在四项之后，避免信息丢失。
 */
export function recordingStatBuckets(
  events: ReadonlyArray<Pick<RecordingEvent, 'kind'>>,
): RecordingStat[] {
  let click = 0
  let input = 0
  let swipe = 0
  let wait = 0
  const extras = new Map<string, number>()
  for (const event of events) {
    const kind = String(event.kind ?? '').trim().toLowerCase()
    if (CLICK_KINDS.has(kind)) click += 1
    else if (INPUT_KINDS.has(kind)) input += 1
    else if (SWIPE_KINDS.has(kind)) swipe += 1
    else if (WAIT_KINDS.has(kind)) wait += 1
    else if (kind) extras.set(kind, (extras.get(kind) ?? 0) + 1)
  }
  const result: RecordingStat[] = [
    { key: 'click', label: '点击', count: click },
    { key: 'input', label: '输入', count: input },
    { key: 'swipe', label: '滑动', count: swipe },
    { key: 'wait', label: '等待', count: wait },
  ]
  for (const [kind, count] of extras) result.push({ key: kind, label: KIND_LABEL[kind] ?? kind, count })
  return result
}

function isInputKind(kind: unknown): boolean {
  return String(kind ?? '').trim().toLowerCase() === 'input'
}

/** 连续输入的事件条数（用于摘要里的「触控合并」行）。 */
export function recordingInputCount(events: ReadonlyArray<Pick<RecordingEvent, 'kind'>>): number {
  return events.filter((event) => isInputKind(event.kind)).length
}

/** 连续输入段数（相邻 input 事件算同一条）。 */
export function recordingInputRuns(events: ReadonlyArray<Pick<RecordingEvent, 'kind'>>): number {
  let runs = 0
  let previousWasInput = false
  for (const event of events) {
    const input = isInputKind(event.kind)
    if (input && !previousWasInput) runs += 1
    previousWasInput = input
  }
  return runs
}

/** 摘要「触控合并」行文案；没有输入事件时显示 —。 */
export function recordingTouchMergeText(
  events: ReadonlyArray<Pick<RecordingEvent, 'kind'>>,
): string {
  const count = recordingInputCount(events)
  if (count === 0) return '—'
  const runs = recordingInputRuns(events)
  return runs < count ? `连续输入 ${count} 条 · 合并为 ${runs} 段` : `连续输入 ${count} 条`
}

/** 设备显示分辨率：meta.screen / 视频分段尺寸，取第一个有效值。 */
export function recordingResolution(recording: Recording | null | undefined): string {
  const meta = (recording?.meta ?? {}) as Record<string, unknown>
  const direct = Array.isArray(meta.screen) ? meta.screen : []
  if (direct.length >= 2 && Number(direct[0]) > 0 && Number(direct[1]) > 0) {
    return `${Number(direct[0])} × ${Number(direct[1])}`
  }
  const video = parseRecordingVideoMeta(recording)
  for (const segment of video?.segments ?? []) {
    // 设备显示分辨率优先；video_screen 是录屏输出尺寸，可能被 video_size 缩放。
    for (const size of [segment.screen, segment.video_screen]) {
      if (Array.isArray(size) && size.length >= 2 && Number(size[0]) > 0 && Number(size[1]) > 0) {
        return `${Number(size[0])} × ${Number(size[1])}`
      }
    }
  }
  return '—'
}

/** 页面副标题：`3 段草稿 · 最近 7 天录制 26 分钟 · 已转换 8 段`。 */
export function recordingPageMeta(
  items: ReadonlyArray<Recording>,
  now: number = Date.now(),
): string {
  const drafts = items.filter((item) => !item.script_id).length
  const converted = items.filter((item) => Boolean(item.script_id)).length
  const weekAgo = now - 7 * 24 * 60 * 60 * 1000
  let minutes = 0
  for (const item of items) {
    const created = Date.parse(item.created_at ?? item.started_at ?? '')
    if (!Number.isFinite(created) || created < weekAgo) continue
    const duration = recordingDurationMs(item)
    if (duration !== null) minutes += duration
  }
  const rounded = Math.round(minutes / 60_000)
  return `${drafts} 段草稿 · 最近 7 天录制 ${rounded} 分钟 · 已转换 ${converted} 段`
}
