// 录制视频元数据 + 内容时间轴：把分段 mp4 和墙上时钟事件映射到一条连续内容时间。
import type {
  Recording,
  RecordingEvent,
  RecordingVideoMeta,
  RecordingVideoSegment,
} from '@/types/api'

const STATUSES = new Set([
  'starting',
  'recording',
  'paused',
  'completed',
  'partial',
  'failed',
  'skipped',
  'disabled',
  'disk_full',
  'capped',
  'deleted',
])

export interface RecordingEventPoint {
  event: RecordingEvent
  contentMs: number
  /** 0..100 */
  percent: number
  /** 所在分段；事件落在段间空隙时为 null */
  segmentIndex: number | null
}

export interface RecordingTimeline {
  segments: RecordingVideoSegment[]
  totalMs: number
  events: RecordingEventPoint[]
}

export interface PlaybackPosition {
  segment: RecordingVideoSegment
  localMs: number
}

export interface ContentRect {
  left: number
  top: number
  width: number
  height: number
}

export interface Point {
  x: number
  y: number
}

function finiteNumber(value: unknown, fallback = 0): number {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

export function parseRecordingVideoMeta(recording: Recording | null | undefined): RecordingVideoMeta | null {
  const raw = recording?.meta?.video
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const value = raw as Record<string, unknown>
  const status = typeof value.status === 'string' && STATUSES.has(value.status) ? value.status : 'failed'
  const rawSegments = Array.isArray(value.segments) ? value.segments : []
  const segments: RecordingVideoSegment[] = rawSegments.flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const seg = item as Record<string, unknown>
    if (typeof seg.path !== 'string' || !seg.path) return []
    return [
      {
        index: finiteNumber(seg.index),
        path: seg.path,
        url: typeof seg.url === 'string' ? seg.url : null,
        size: finiteNumber(seg.size),
        capture_started_at_ms: finiteNumber(seg.capture_started_at_ms),
        capture_ended_at_ms: finiteNumber(seg.capture_ended_at_ms),
        duration_ms: Math.max(1, finiteNumber(seg.duration_ms)),
        media_start_ms: finiteNumber(seg.media_start_ms),
        gap_before_ms: finiteNumber(seg.gap_before_ms),
        screen: Array.isArray(seg.screen) ? seg.screen.map((v) => finiteNumber(v)) : null,
        video_screen: Array.isArray(seg.video_screen)
          ? seg.video_screen.map((v) => finiteNumber(v))
          : null,
        rotation: typeof seg.rotation === 'number' ? seg.rotation : null,
      },
    ]
  })
  segments.sort((a, b) => a.index - b.index)
  return {
    enabled: Boolean(value.enabled),
    status: status as RecordingVideoMeta['status'],
    error: typeof value.error === 'string' ? value.error : null,
    started_at_ms: finiteNumber(value.started_at_ms),
    segment_seconds: finiteNumber(value.segment_seconds, 170),
    max_minutes: finiteNumber(value.max_minutes),
    min_free_mb: finiteNumber(value.min_free_mb),
    total_bytes: finiteNumber(value.total_bytes),
    segments,
    deleted_files: typeof value.deleted_files === 'number' ? value.deleted_files : undefined,
    updated_at_ms: typeof value.updated_at_ms === 'number' ? value.updated_at_ms : undefined,
  }
}

function wallMs(value: string): number {
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

/** 事件墙钟 → 内容时间：段内按比例，段间空隙压到下一段开头。 */
export function eventContentMs(
  event: RecordingEvent,
  segments: RecordingVideoSegment[],
): { contentMs: number; segmentIndex: number | null } {
  const wall = wallMs(event.created_at)
  if (segments.length === 0 || wall <= 0) return { contentMs: 0, segmentIndex: null }
  for (const segment of segments) {
    if (wall < segment.capture_started_at_ms) {
      return { contentMs: segment.media_start_ms, segmentIndex: segment.index }
    }
    if (wall <= segment.capture_ended_at_ms) {
      const duration = Math.max(1, segment.capture_ended_at_ms - segment.capture_started_at_ms)
      const offset = ((wall - segment.capture_started_at_ms) / duration) * segment.duration_ms
      return {
        contentMs: segment.media_start_ms + Math.min(segment.duration_ms, Math.max(0, offset)),
        segmentIndex: segment.index,
      }
    }
  }
  const last = segments[segments.length - 1]
  return { contentMs: last.media_start_ms + last.duration_ms, segmentIndex: last.index }
}

export function buildRecordingTimeline(
  segments: RecordingVideoSegment[],
  events: RecordingEvent[],
): RecordingTimeline {
  const ordered = [...segments].sort((a, b) => a.index - b.index)
  const totalMs = ordered.reduce(
    (max, segment) => Math.max(max, segment.media_start_ms + segment.duration_ms),
    0,
  )
  const points = events.map((event) => {
    const mapped = eventContentMs(event, ordered)
    const percent = totalMs > 0 ? Math.min(100, Math.max(0, (mapped.contentMs / totalMs) * 100)) : 0
    return { event, contentMs: mapped.contentMs, percent, segmentIndex: mapped.segmentIndex }
  })
  return { segments: ordered, totalMs, events: points }
}

export function segmentAtContent(timeline: RecordingTimeline, contentMs: number): PlaybackPosition | null {
  if (timeline.segments.length === 0) return null
  const target = Math.min(Math.max(0, contentMs), Math.max(0, timeline.totalMs - 1))
  for (const segment of timeline.segments) {
    const end = segment.media_start_ms + segment.duration_ms
    if (target < end || segment === timeline.segments[timeline.segments.length - 1]) {
      return { segment, localMs: Math.max(0, Math.min(segment.duration_ms, target - segment.media_start_ms)) }
    }
  }
  const last = timeline.segments[timeline.segments.length - 1]
  return { segment: last, localMs: last.duration_ms }
}

export function findEventPoint(timeline: RecordingTimeline, seq: number): RecordingEventPoint | null {
  return timeline.events.find((point) => point.event.seq === seq) ?? null
}

/** 视频元素按 object-fit: contain 显示时的真实画面矩形（相对元素自身的黑边偏移）。 */
export function videoContentRect(
  boxWidth: number,
  boxHeight: number,
  videoWidth: number,
  videoHeight: number,
): ContentRect {
  if (boxWidth <= 0 || boxHeight <= 0 || videoWidth <= 0 || videoHeight <= 0) {
    return { left: 0, top: 0, width: 0, height: 0 }
  }
  const scale = Math.min(boxWidth / videoWidth, boxHeight / videoHeight)
  const width = videoWidth * scale
  const height = videoHeight * scale
  return {
    left: Math.max(0, (boxWidth - width) / 2),
    top: Math.max(0, (boxHeight - height) / 2),
    width,
    height,
  }
}

function finitePoint(value: unknown): Point | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as { x?: unknown; y?: unknown }
  if (raw.x === null || raw.x === undefined || raw.y === null || raw.y === undefined) return null
  const x = Number(raw.x)
  const y = Number(raw.y)
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null
}

/** 事件在设备屏幕上的锚点：优先 x/y，其次滑动起终点、元素坐标。 */
export function eventPoint(event: RecordingEvent): Point | null {
  const payload = event.payload ?? {}
  const direct = finitePoint(payload)
  if (direct) return direct
  const from = finitePoint(payload.from)
  if (from) return from
  const to = finitePoint(payload.to)
  if (to) return to
  for (const candidate of [payload.node, payload.target]) {
    const point = finitePoint(candidate)
    if (point && (candidate as { by?: string }).by === 'point') return point
  }
  return null
}

/** 滑动/拖拽的完整轨迹；没有 path 采样时退化为起终点。 */
export function eventPathPoints(event: RecordingEvent): Point[] {
  const payload = event.payload ?? {}
  const raw = payload.path
  if (Array.isArray(raw)) {
    const points: Point[] = []
    for (const item of raw) {
      if (Array.isArray(item) && item.length >= 2) {
        const point = { x: Number(item[0]), y: Number(item[1]) }
        if (Number.isFinite(point.x) && Number.isFinite(point.y)) points.push(point)
      } else {
        const point = finitePoint(item)
        if (point) points.push(point)
      }
    }
    if (points.length >= 2) return points
  }
  const from = finitePoint(payload.from)
  const to = finitePoint(payload.to)
  if (from && to) return [from, to]
  const point = eventPoint(event)
  return point ? [point] : []
}

/** 录制总时长（墙钟）；进行中/无结束时间返回 null。 */
export function recordingDurationMs(recording: Recording | null | undefined): number | null {
  const start = Date.parse(recording?.started_at ?? '')
  const end = Date.parse(recording?.ended_at ?? '')
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null
  return end - start
}

export function formatVideoStatus(status: RecordingVideoMeta['status']): string {
  switch (status) {
    case 'recording':
      return '录屏中'
    case 'paused':
      return '录屏暂停'
    case 'completed':
      return '可回放'
    case 'partial':
      return '部分可回放'
    case 'failed':
      return '录屏失败'
    case 'skipped':
      return '未录屏（设备不支持）'
    case 'disabled':
      return '未开启录屏'
    case 'disk_full':
      return '磁盘不足，已停录'
    case 'capped':
      return '达到时长上限'
    case 'deleted':
      return '视频已删除'
    default:
      return '录屏准备中'
  }
}
