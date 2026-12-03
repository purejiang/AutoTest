// 录制列表/摘要的纯展示逻辑：行状态（录制中 / 草稿 / 已生成脚本）、时长文案、
// 事件类型计数、录屏不可用时的降级说明。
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