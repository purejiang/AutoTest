// 运行报表响应类型（契约 §7.5.1，与 docs/openapi.json 的 RunTimelineOut 对齐）

export type TimelineKind = 'step' | 'bucket' | 'context' | 'custom' | 'full'
export type DetailTabKey = 'overview' | 'logcat' | 'network' | 'screenshots' | 'device' | 'events'

export type TimelineLayerState = 'available' | 'not_enabled' | 'unsupported' | 'failed' | 'empty'

export type TimelineLayerName =
  | 'app_fps'
  | 'mirror_fps'
  | 'device_state'
  | 'network'
  | 'logcat'
  | 'screenshots'
  | 'events'

export interface TimelineRange {
  start: string
  end: string
}

export interface TimelineLayer {
  state: TimelineLayerState
  reason?: string | null
  coverage?: TimelineRange[]
}

export interface TimelinePoint {
  ts: string
  value: number | null
  dims: Record<string, string | number | null>
}

export interface TimelineGap {
  start: string
  end: string
  reason: string
}

export interface TimelineSeries {
  metric: string
  unit: string
  downsampled: boolean
  points: TimelinePoint[]
  gaps: TimelineGap[]
}

/** 步骤分段计时（契约 §5 output.timing）：前置/后置为扣暂停活跃耗时，exec_ended_at 为墙钟 ISO。 */
export interface TimelineStepTiming {
  before_wait_ms: number
  exec_ms: number
  after_wait_ms: number
  exec_ended_at: string
}

export interface TimelineStep {
  step_result_id: number
  step_id: string
  name: string
  type: string
  status: string
  node_address: string
  started_at: string | null
  ended_at: string | null
  duration_ms: number
  /** skipped/旧运行为 null（或字段缺失）；仅用于分段展示，不改变选窗口径。 */
  timing?: TimelineStepTiming | null
  error: unknown
}

export interface TimelineNode {
  ts?: string | null
  step_result_id?: number
  step_id?: string | null
  name?: string
  artifact_id?: number
  approx?: boolean
  url?: string
  from?: string
  to?: string
  start?: string
  end?: string
  count?: number
}

export interface TimelineNodes {
  failures: TimelineNode[]
  screenshots: TimelineNode[]
  network_switches: TimelineNode[]
  network_density: TimelineNode[]
}

export interface TimelineTrack {
  unit: string
  points: Array<Record<string, unknown>>
}

export interface TimelineDeviceSnapshot {
  ts?: string
  sample_ts?: string
  age_ms?: number
  in_window?: boolean
  device?: Record<string, unknown> | null
  app?: Record<string, unknown> | null
  network?: Record<string, unknown> | null
  battery?: Record<string, unknown> | null
  storage?: Record<string, unknown> | null
  trigger?: string
}

export interface TimelineDeviceChange {
  ts?: string
  trigger?: string
  text?: string
  app?: Record<string, unknown> | null
  battery?: Record<string, unknown> | null
  network?: Record<string, unknown> | null
  storage?: Record<string, unknown> | null
}

export interface TimelinePageItems<T = Record<string, unknown>> {
  items: T[]
  total: number
  next_cursor: string | null
  q?: string | null
  coverage?: 'indexed' | 'full' | 'none'
}

export interface TimelineEvidence {
  device_state: { snapshot: TimelineDeviceSnapshot | null; changes: TimelineDeviceChange[] }
  network: TimelinePageItems
  screenshots: TimelineNode[]
  logcat: TimelinePageItems
  events: Array<Record<string, unknown>>
}

export interface RunTimeline {
  run: {
    id: number
    status: string
    started_at: string
    ended_at: string
    range: TimelineRange
  }
  selection: {
    start: string
    end: string
    kind: TimelineKind
    step_id?: string | null
    clipped: boolean
  }
  layers: Partial<Record<TimelineLayerName, TimelineLayer>>
  series: Partial<Record<'app_fps' | 'mirror_fps', TimelineSeries>>
  tracks: Record<string, TimelineTrack>
  steps: TimelineStep[]
  nodes: TimelineNodes
  evidence: TimelineEvidence
  generated_at: string
}

/** 与后端 query.LAYERS_ALL 对齐（layers 参数使用层组名，不是曲线指标名）。 */
export const TIMELINE_LAYERS_PARAM = 'metrics,steps,device_state,network,logcat,screenshots,events'

export const TIMELINE_LAYERS: Array<{ key: TimelineLayerName; label: string }> = [
  { key: 'app_fps', label: '应用帧率' },
  { key: 'mirror_fps', label: '镜像输出帧率' },
  { key: 'device_state', label: '设备状态' },
  { key: 'network', label: '连接记录' },
  { key: 'logcat', label: 'logcat' },
  { key: 'screenshots', label: '截图' },
  { key: 'events', label: '运行事件' },
]

export const LAYER_STATE_LABEL: Record<TimelineLayerState, string> = {
  available: '已采集',
  not_enabled: '未开启采集',
  unsupported: '设备/系统不支持',
  failed: '采集失败',
  empty: '所选范围内无记录',
}

export const SELECTION_KIND_LABEL: Record<TimelineKind, string> = {
  step: '步骤区间',
  bucket: '采样桶',
  context: '上下文窗口',
  custom: '框选窗口',
  full: '整段运行',
}

export const GAP_REASON_LABEL: Record<string, string> = {
  unsupported: '设备不支持',
  sample_failed: '采样失败',
  no_session: '无镜像会话',
  not_running: '镜像未运行',
  session_changed: '镜像会话切换',
  app_changed: '前台应用切换',
  gap: '采样间隔过大',
  missing: '指标缺口',
}
