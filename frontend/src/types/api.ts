// AutoTest v0.2 前端类型（与 docs/contracts.md 及后端 v0.2 模型对齐）
//
// v0.2 变更（不保留旧数据兼容分支）：
//   - Script.source = manual | mirror | physical | imported；origin_recording_id 记录来源录制。
//   - 节点执行条件改为 { mode, timeout_ms, poll_interval_ms, condition }；
//     condition 支持 group(and/or) / not / target / app / time。
//   - 运行事件新增 when_started / when_result。

export type TriState = 'follow' | 'on' | 'off'

export type RunStatus =
  | 'queued'
  | 'running'
  | 'paused'
  | 'stopping'
  | 'succeeded'
  | 'partial'
  | 'failed'
  | 'aborted'
  | 'stopped'
  | 'interrupted'

export type StepResultStatus = 'passed' | 'failed' | 'skipped' | 'error'

export type RecordingStatus = 'recording' | 'paused' | 'stopped'

/** 录制模式：web = 镜像录制（值的名字沿用后端契约），physical = 真机录制。 */
export type RecordingMode = 'web' | 'physical'

export type NodeType =
  | 'click'
  | 'long_click'
  | 'swipe'
  | 'drag'
  | 'input'
  | 'key'
  | 'wait'
  | 'app'
  | 'shell'
  | 'assert'
  | 'sub_script'
  | 'screenshot'

export type TargetBy =
  | 'text'
  | 'text_contains'
  | 'resource_id'
  | 'content_desc'
  | 'class_name'
  | 'xpath'
  | 'point'

export interface Target {
  by: TargetBy
  value?: string
  index?: number
  x?: number
  y?: number
  /** 录制/拾取时的设备分辨率；换机回放时按当前屏幕比例换算。 */
  source_screen?: number[]
}

// ---------------------------------------------------------------- v0.2 执行条件

export type ConditionState = 'visible' | 'gone'
export type AppConditionState = 'foreground' | 'background'
export type ConditionGroupOp = 'and' | 'or'

/** 目标条件：检查某个元素可见/消失。 */
export interface ConditionTarget {
  type: 'target'
  target: Target
  state: ConditionState
}

/** 应用条件：检查前台应用。 */
export interface ConditionApp {
  type: 'app'
  package: string
  activity?: string | null
  state: AppConditionState
}

/** 时间条件：days 用 1..7（周一=1，周日=7）；start/end 为本地 HH:mm。 */
export interface ConditionTime {
  type: 'time'
  start: string
  end: string
  days: number[]
}

/** 逻辑分组：可嵌套任意条件。 */
export interface ConditionGroup {
  type: 'group'
  op: ConditionGroupOp
  items: ConditionNode[]
}

/** 取反。 */
export interface ConditionNot {
  type: 'not'
  item: ConditionNode
}

export type ConditionNode = ConditionGroup | ConditionNot | ConditionTarget | ConditionApp | ConditionTime

export interface When {
  mode: 'require' | 'optional'
  timeout_ms: number
  poll_interval_ms: number
  condition: ConditionNode
}

export interface Retry {
  count: number
  interval_ms: number
}

export interface OnFail {
  action: 'abort' | 'continue' | 'goto'
  target_id?: string
}

export type RerunSafety = 'safe' | 'destructive' | 'stateful'

// ---- 12 类节点 params
export interface ClickParams {
  target: Target
}
export interface LongClickParams {
  target: Target
  duration_ms?: number
}
export interface SwipeParams {
  from: Target
  to: Target
  duration_ms?: number
  /** 轨迹采样点的源设备分辨率；from/to 各自的 Target 也有 source_screen。 */
  source_screen?: number[]
}
export interface DragParams {
  from: Target
  to: Target
  duration_ms?: number
  source_screen?: number[]
}
export interface InputParams {
  text: string
  target?: Target | null
  clear_first?: boolean
}
export interface KeyParams {
  key?: string
  keycode?: number
}
export interface WaitParams {
  mode: 'sleep' | 'until'
  ms?: number
  target?: Target | null
  state?: 'visible' | 'gone'
  timeout_ms?: number
  interval_ms?: number
}
export interface AppParams {
  action: 'launch' | 'stop' | 'clear' | 'restart' | 'grant'
  package?: string | null
  activity?: string | null
}
export interface ShellParams {
  command: string
  timeout_ms?: number
  check_exit_code?: boolean
}
export interface AssertParams {
  kind: 'exists' | 'not_exists' | 'text_contains' | 'foreground'
  target?: Target | null
  value?: string
}
export interface SubScriptParams {
  script_id: string
  variables?: Record<string, string>
}
export interface ScreenshotParams {
  name?: string | null
}

export interface StepNode {
  id: string
  name: string
  type: NodeType
  description: string
  enabled: boolean
  /** null = 未启用执行条件（默认关闭） */
  when: When | null
  timeout_ms: number | null
  delay_before_ms: number
  delay_after_ms: number
  retry: Retry | null
  on_fail: OnFail | null
  screenshot_on_fail: boolean
  rerun_safety: RerunSafety
  tags: string[]
  params: Record<string, unknown>
}

export type BoundaryMode = 'off' | 'strict' | 'auto'
export type BoundaryTargetBy = 'text' | 'resource_id' | 'content_desc'

export interface BoundaryClickTarget {
  by: BoundaryTargetBy
  value: string
  index?: number
}

export type BoundaryDismiss =
  | { type: 'click'; target: BoundaryClickTarget }
  | { type: 'key'; key: 'back' }

export interface BoundaryRule {
  id: string
  when_package: string[]
  when_text_any: string[]
  dismiss: BoundaryDismiss
  max_per_run: number
}

/** 运行边界（v0.4.3）：脚本设置里的可选字段；旧脚本缺省按 off 处理。 */
export interface BoundarySettings {
  mode: BoundaryMode
  allowed_packages: string[]
  max_handled_per_run: number
  rules: BoundaryRule[]
}

export interface ScriptSettings {
  default_timeout_ms: number
  /** 全节点默认执行前停顿；节点 delay_before_ms=0 时生效（0 = 不停顿） */
  default_delay_before_ms: number
  /** 全节点默认执行后停顿；节点 delay_after_ms=0 时生效（0 = 不停顿） */
  default_delay_after_ms: number
  /**
   * 回放节奏口径：gaps = 执行前整段 sleep(delay_before_ms)（手写/旧脚本）；
   * anchored = delay_before_ms 是「上一动作起点 → 本步动作起点」的最小间隔，节点自身耗时不累积（录制转换生成）。
   */
  timeline_mode: 'gaps' | 'anchored'
  on_fail: 'abort' | 'continue'
  logcat: TriState
  /** logcat 范围：device=整机；app=只保留脚本涉及应用（运行时按 PID 过滤）。 */
  logcat_scope: 'device' | 'app'
  /** app 范围的显式包名；留空时从 app 节点推断。 */
  logcat_package: string
  /** 域名抓包：follow 跟随全局默认（capture.network.enabled），on/off 覆盖。 */
  network_capture: TriState
  /** 设备状态采样：follow 跟随全局默认（capture.device_state.enabled），on/off 覆盖。 */
  device_state: TriState
  retry: Retry | null
  /** 失败截图脚本级三态：follow 取 engine.screenshot_on_fail；节点自身 screenshot_on_fail 仍需开启。 */
  screenshot_on_fail: TriState
  /** 每步截图：follow 取 engine.screenshot_each_step，on/off 覆盖。 */
  screenshot_each_step: TriState
  /** 新建节点默认重跑安全性：只作为新节点初值，不参与运行时继承。 */
  default_rerun_safety: RerunSafety
  /** 运行边界（可选；缺省等价 mode=off）。 */
  boundary?: BoundarySettings
}

export interface ScriptData {
  schema_version: number
  name: string
  notes: string
  variables: Record<string, string>
  /** 必填参数名：必须在 variables 里；运行创建时解析后为空会被拦截。 */
  required_variables?: string[]
  settings: ScriptSettings
  defaults: { retry: Retry | null }
  steps: StepNode[]
}

export type ScriptSource = 'manual' | 'mirror' | 'physical' | 'imported' | 'restored'

/** 项目 = 脚本的归属分组（一个脚本最多属于一个项目；null = 未归类）。 */
export interface Project {
  id: string
  name: string
  /** 复用 StatusTag 的 tone（blue/green/violet/amber/cyan/gray）；空 = 前端自动配色。 */
  color: string
  notes: string
  created_at: string | null
  updated_at: string | null
}

/** 脚本列表排序（服务端；默认 updated_desc，与历史顺序一致）。 */
export type ScriptSort = 'updated_desc' | 'updated_asc' | 'name' | 'last_run_desc' | 'usage_desc'

/**
 * 脚本「运行结果」桶（契约 §7.2，后端 run_status.py 为单一来源）：
 * success=succeeded；partial=partial；failed=failed/aborted/stopped/interrupted；draft=从未运行；
 * 活跃态（queued/running/paused/stopping）不进任何桶，只出现在「全部」。
 */
export type ScriptRunResult = 'success' | 'partial' | 'failed' | 'draft'

/** GET /scripts/facets：每个维度在「其他筛选生效、不限本维度」的集合上计数。 */
export interface ScriptFacets {
  /** 当前全部筛选同时生效时的条数。 */
  total: number
  results: Record<ScriptRunResult, number>
  sources: Record<string, number>
  /** 注册表里的项目都列（含 0 个），未归类（project_id=null）最后。 */
  projects?: Array<{ project_id: string | null; name: string; count: number }>
  enabled?: { on: number; off: number }
}

/** 脚本列表/详情附带的“最近一次运行”摘要（后端 additive 字段）。 */
export interface ScriptLastRun {
  id: number
  status: RunStatus
  started_at: string | null
  ended_at: string | null
  created_at: string
  device_serial: string
  error: { code?: string; message?: string; handled?: boolean; handled_by?: string } | null
  summary: {
    passed_steps?: number
    failed_steps?: number
    skipped_steps?: number
    handled_failed_steps?: number
    unhandled_failed_steps?: number
    duration_ms?: number
    total_steps?: number
  } | null
}

export interface Script {
  id: string
  name: string
  notes: string
  source: ScriptSource
  /** 由录制生成时的来源录制 id；手动/导入为空。 */
  origin_recording_id?: string | null
  schema_version: number
  data: ScriptData
  step_count?: number
  /** 列表摘要（后端 additive）：变量数 / 子脚本节点数，列表与选择器不必读完整 data。 */
  variable_count?: number
  sub_script_count?: number
  /** 所属项目（信封字段）：null / 缺失 = 未归类；指向已删除项目时 UI 也按未归类显示。 */
  project_id?: string | null
  /** false = 已禁用：默认不进选择器、禁止运行、被引用时运行预检报错。 */
  enabled?: boolean
  disabled_reason?: string
  /** 脚本是 JSON 文件，时间戳可能缺失（导入/手写文件）时为 null。 */
  created_at: string | null
  updated_at: string | null
  last_run?: ScriptLastRun | null
}

export interface ValidationErrorItem {
  path: string
  code: string
  message: string
}

export interface ScriptValidation {
  valid: boolean
  errors: ValidationErrorItem[]
  warnings: ValidationErrorItem[]
}

// ---- 设备
export interface DeviceMirrorInfo {
  active: boolean
  width?: number
  height?: number
}

export interface Device {
  serial: string
  state: string
  model: string
  brand: string
  android_version: string
  sdk: number
  screen_width: number
  screen_height: number
  rotation: number
  mirror: DeviceMirrorInfo
  busy: boolean
  busy_reason?: string
  fake?: boolean
}

export interface HierarchyNode {
  class_name: string
  text: string
  resource_id: string
  content_desc: string
  package: string
  bounds: [number, number, number, number]
  clickable: boolean
  enabled: boolean
  visible: boolean
  children: HierarchyNode[]
}

// ---- 运行
export interface Run {
  id: number
  script_id: string | null
  script_name: string
  device_serial: string
  status: RunStatus
  started_at: string | null
  ended_at: string | null
  current_step_id: string | null
  step_index: number
  total_steps: number
  error: { code?: string; message?: string; handled?: boolean; handled_by?: string } | null
  summary: {
    passed_steps?: number
    failed_steps?: number
    skipped_steps?: number
    handled_failed_steps?: number
    unhandled_failed_steps?: number
    duration_ms?: number
    total_steps?: number
  } | null
  created_at: string
  debug?: { step_mode?: boolean; breakpoints?: string[] } | null
  /** 新运行 = 创建时解析后的固定参数表（根变量已解析）；旧运行 = 本次变量覆盖。 */
  variables?: Record<string, string>
  /** 本次运行实际生效值；新运行等于参数表，旧运行为脚本默认 + 覆盖。 */
  effective_variables?: Record<string, string>
}

/** 条件求值结果（后端字段未完全冻结时兼容多种落点，仅用于展示）。 */
export interface StepConditionOutcome {
  evaluated?: boolean
  met?: boolean
  skipped?: boolean
  failed?: boolean
  waited_ms?: number
  timeout_ms?: number
  state?: string
  detail?: string
  /** 后端 v0.2 的条件中文摘要（when_result / step output 携带）。 */
  condition_summary?: string
}

export interface StepResult {
  id: number
  run_id: number
  step_id: string
  step_name: string
  step_type: string
  step_index: number
  status: StepResultStatus
  attempts: number
  started_at: string | null
  ended_at: string | null
  duration_ms: number
  error: { code?: string; message?: string; handled?: boolean; handled_by?: string } | null
  output: Record<string, unknown> | null
  /** v0.2：条件求值结果（可能位于 output.when 内）。 */
  when?: StepConditionOutcome | null
}

export interface RunDetail extends Run {
  steps: StepResult[]
  artifacts: Artifact[]
  /** 快照对应的脚本文件已丢失；可从运行快照恢复。 */
  script_missing?: boolean
}

export interface RunEvent {
  seq: number
  type: string
  payload: Record<string, unknown>
  created_at: string
}

export interface Artifact {
  id: number
  run_id: number | null
  step_result_id: number | null
  kind: string
  name: string
  path: string
  /** 产物直链（后端 /artifacts/<相对路径>），无直链时为 null */
  url?: string | null
  size: number
  created_at: string
}

// ---- WS 信封
export interface WsStateMsg {
  kind: 'state'
  run_id?: number
  status?: RunStatus | RecordingStatus
  last_seq?: number
  event_count?: number
}

export interface WsEventMsg {
  kind: 'event'
  seq: number
  type: string
  payload: Record<string, unknown>
  confidence?: string
  ts: string
}

export interface WsControlMsg {
  kind: 'config' | 'flush' | 'error' | 'stats' | 'pong' | 'hello'
  [key: string]: unknown
}

// ---- 录制
export interface Recording {
  id: string
  name: string
  mode: RecordingMode
  serial: string
  status: RecordingStatus
  started_at: string | null
  ended_at: string | null
  event_count: number
  /** 已转脚本时关联的脚本 id / 名称（v0.2 录制页新增关联脚本列）。 */
  script_id: string | null
  script_name: string | null
  meta: Record<string, unknown> | null
  created_at: string
}

export type RecordingVideoStatus =
  | 'starting'
  | 'recording'
  | 'paused'
  | 'completed'
  | 'partial'
  | 'failed'
  | 'skipped'
  | 'disabled'
  | 'disk_full'
  | 'capped'
  | 'deleted'

export interface RecordingVideoSegment {
  index: number
  path: string
  url?: string | null
  size: number
  capture_started_at_ms: number
  capture_ended_at_ms: number
  duration_ms: number
  media_start_ms: number
  gap_before_ms: number
  screen?: number[] | null
  /** 实际录制尺寸（缩放到长边上限时与 screen 不同）；旧录制没有此字段。 */
  video_screen?: number[] | null
  rotation?: number | null
}

export interface RecordingVideoMeta {
  enabled: boolean
  status: RecordingVideoStatus
  error: string | null
  started_at_ms: number
  segment_seconds: number
  max_minutes: number
  min_free_mb: number
  total_bytes: number
  segments: RecordingVideoSegment[]
  deleted_files?: number
  updated_at_ms?: number
}

export interface RecordingEvent {
  seq: number
  kind: string
  payload: {
    x?: number | null
    y?: number | null
    duration_ms?: number | null
    text?: string | null
    key?: string | null
    /** 后端落库字段为 node */
    node?: Target | null
    from?: { x: number; y: number } | null
    to?: { x: number; y: number } | null
    /** 滑动/拖拽轨迹采样点（后端落库字段），兼容 {x,y} 与 [x,y]。 */
    path?: Array<{ x: number; y: number } | [number, number]> | null
    target?: Target | null
    screenshot?: string | null
    screenshot_error?: string | null
    screenshot_at?: string | null
    confidence_reason?: string
    [key: string]: unknown
  }
  confidence: 'high' | 'medium' | 'low'
  created_at: string
}

// ---- 报告/设置/健康
export interface Report {
  id: string
  run_id: number
  status: string
  path: string
  size: number
  summary: Record<string, unknown> | null
  created_at: string
  url?: string
}

export interface SettingEntry {
  key: string
  type: 'string' | 'int' | 'bool' | 'enum'
  title: string
  /** 一行短说明：放在标题下方；长解释放 help（标题右侧 ?）。 */
  desc?: string | null
  /** 可选的长说明：标题右侧 HelpTip 展示。 */
  help?: string | null
  min?: number | null
  max?: number | null
  /** type='enum' 时的可选项（后端可能返回 null） */
  options?: Array<{ label: string; value: string }> | null
  /** 代码默认值（GET /api/settings 的 additive 字段） */
  default?: unknown
  /** 空值默认值的可读展示（如数据目录绝对路径），作为输入框占位符 */
  default_display?: string | null
  /** bootstrap = 启动项（只读，改配置文件/环境变量）；runtime = 设置页可保存 */
  layer?: 'bootstrap' | 'runtime' | string | null
  /** 是否允许在设置页保存（启动项为 false） */
  writable?: boolean | null
  /** 对应环境变量名（没有映射时为 null） */
  env?: string | null
}

export interface SettingsResponse {
  effective: Record<string, unknown>
  sources: Record<string, 'default' | 'file' | 'env'>
  /** 配置文件路径（启动项提示用，additive 字段） */
  config_file?: string
  /** POST /api/settings/reload 时：改了但需要重启才生效的启动项 */
  restart_required?: string[] | null
  schema: SettingEntry[]
}

export interface RootVariablesResponse {
  variables: Record<string, string>
  /** 根变量文件路径（默认 ~/.autotest/variables.json） */
  path: string
}

export interface HealthResponse {
  status: string
  version: string
  db: string
  adb: { path: string; version: string; devices: number }
  data_dir: string
  /** 脚本 JSON 目录（additive） */
  scripts_dir?: string
  /** 配置文件路径（additive） */
  config_file?: string
  /** 后端运行代码的构建元信息（源码运行时由 git 推断） */
  build?: { commit: string | null; dirty: boolean | null; built_at: string | null }
}

export interface MaintenanceStats {
  db_size: number
  /** SQLite freelist 可回收空间（VACUUM 后释放）；旧后端可能没有该字段。 */
  db_free_bytes?: number
  artifacts_size: number
  reports_size?: number
  data_dir_size?: number
  scripts_dir_size?: number
  trash_scripts?: number
  runs: number
  artifacts: number
  oldest_run_at: string | null
  retention_days: number
}

// ---- API 错误信封
export interface ApiErrorEnvelope {
  error: { code: string; message: string; details?: Record<string, unknown> }
}

// ---- 批量删除（v0.2 单条失败不阻塞其他条）
export interface BulkDeleteFailure<TId extends string | number = string> {
  id: TId
  code: string
  message: string
}

export interface BulkDeleteResult<TId extends string | number = string> {
  deleted: number
  failed: BulkDeleteFailure<TId>[]
}

export interface ItemsResponse<T> {
  items: T[]
  total: number
}
