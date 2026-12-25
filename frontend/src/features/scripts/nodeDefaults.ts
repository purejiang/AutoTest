// 12 类节点的元信息、默认 params、新建节点构造、脚本数据兜底（v0.2：when 默认关闭）。
import { createDefaultWhen } from './lib/condition'
import type {
  NodeType,
  RerunSafety,
  Script,
  ScriptData,
  ScriptSettings,
  StepNode,
  TriState,
  When,
} from '@/types/api'

import { NODE_TYPE_GROUPS, NODE_TYPE_META, NODE_TYPES, type NodeTypeMeta } from '@/lib/nodeTypes'

export { NODE_TYPE_GROUPS, NODE_TYPE_META, NODE_TYPES }
export type { NodeTypeMeta }

/** 节点「重跑安全性」选项：NodeForm 与脚本默认（新建节点初值）共用。 */
export { RERUN_SAFETY_OPTIONS } from './lib/options'

const RERUN_SAFETY_VALUES = new Set<RerunSafety>(['safe', 'stateful', 'destructive'])

function textTarget(): Record<string, unknown> {
  return { by: 'text', value: '', index: 0 }
}

const DEFAULT_PARAMS: Record<NodeType, () => Record<string, unknown>> = {
  click: () => ({ target: textTarget() }),
  long_click: () => ({ target: textTarget(), duration_ms: 800 }),
  swipe: () => ({
    from: { by: 'point', x: 540, y: 1600 },
    to: { by: 'point', x: 540, y: 600 },
    duration_ms: 300,
  }),
  drag: () => ({
    from: { by: 'point', x: 540, y: 1600 },
    to: { by: 'point', x: 540, y: 600 },
    duration_ms: 1000,
  }),
  input: () => ({ text: '', target: null, clear_first: false }),
  key: () => ({ key: 'back' }),
  wait: () => ({ mode: 'sleep', ms: 1000 }),
  app: () => ({ action: 'launch', package: '' }),
  shell: () => ({ command: '', timeout_ms: 10000, check_exit_code: true }),
  assert: () => ({ kind: 'exists', target: textTarget() }),
  sub_script: () => ({ script_id: '', variables: {} }),
  screenshot: () => ({ name: null }),
}

export function defaultParams(type: NodeType): Record<string, unknown> {
  const factory = DEFAULT_PARAMS[type] ?? DEFAULT_PARAMS.click
  return factory()
}

function nextStepId(existingIds: string[]): string {
  const used = new Set(existingIds)
  let index = existingIds.length + 1
  while (used.has(`s${index}`)) index += 1
  return `s${index}`
}

/** 新节点短名称：扫描现有「标签+数字」，取最大序号 +1（例如 点击1、点击2、拖拽1）。 */
export function nextNodeName(type: NodeType, steps: StepNode[]): string {
  const label = NODE_TYPE_META[type].label
  let max = 0
  for (const step of steps) {
    const name = String(step.name || '').trim()
    if (!name.startsWith(label)) continue
    const suffix = name.slice(label.length)
    if (!/^\d+$/.test(suffix)) continue
    const value = Number(suffix)
    if (Number.isFinite(value)) max = Math.max(max, value)
  }
  return `${label}${max + 1}`
}

export function createStep(type: NodeType, existingIds: string[]): StepNode {
  return {
    id: nextStepId(existingIds),
    name: `${NODE_TYPE_META[type].label}节点`,
    type,
    description: '',
    enabled: true,
    // v0.2：手动新节点默认不带执行条件；录制节点同样默认关闭。
    when: null,
    timeout_ms: null,
    delay_before_ms: 0,
    delay_after_ms: 0,
    retry: null,
    on_fail: null,
    screenshot_on_fail: true,
    rerun_safety: 'safe',
    tags: [],
    params: defaultParams(type),
  }
}

/** 复制节点：分配新 id、名称追加「副本」，其余字段深拷贝（条件 / 重试 / 参数保持）。 */
export function duplicateStep(step: StepNode, existingIds: string[]): StepNode {
  const copy = JSON.parse(JSON.stringify(step)) as StepNode
  copy.id = nextStepId(existingIds)
  const label = NODE_TYPE_META[step.type]?.label ?? '节点'
  copy.name = step.name ? `${step.name} 副本` : `${label}副本`
  return copy
}

/** 供 UI 显式启用条件时使用。 */
export function createWhen(): When {
  return createDefaultWhen()
}

const DEFAULT_SETTINGS: ScriptSettings = {
  default_timeout_ms: 8000,
  default_delay_before_ms: 0,
  default_delay_after_ms: 0,
  timeline_mode: 'gaps',
  on_fail: 'abort',
  logcat: 'follow',
  logcat_scope: 'device',
  logcat_package: '',
  network_capture: 'follow',
  device_state: 'follow',
  retry: null,
  screenshot_on_fail: 'follow',
  screenshot_each_step: 'follow',
  default_rerun_safety: 'safe',
}

export const DEFAULT_SCRIPT_SETTINGS: ScriptSettings = { ...DEFAULT_SETTINGS }

export function normalizeTriState(value: unknown): TriState {
  if (value === true || value === 'on') return 'on'
  if (value === false || value === 'off') return 'off'
  return 'follow'
}

export function resolveTriState(value: unknown, globalDefault: boolean): boolean {
  const mode = normalizeTriState(value)
  if (mode === 'on') return true
  if (mode === 'off') return false
  return Boolean(globalDefault)
}

/** 新节点应用脚本默认值（目前是重跑安全性；清除数据快捷节点会再覆盖为 destructive）。 */
export function applyNewNodeDefaults(step: StepNode, settings: ScriptSettings): StepNode {
  return { ...step, rerun_safety: settings.default_rerun_safety }
}

export function normalizeScriptData(script: Script): ScriptData {
  return normalizeDraft({ ...(script.data ?? {}), name: script.data?.name ?? script.name })
}

/** 宽松兜底：后端返回的 data 可能缺字段（导入/迁移），前端补齐到完整 ScriptData。 */
export function normalizeDraft(raw: Partial<ScriptData>): ScriptData {
  const rawSafety = raw.settings?.default_rerun_safety
  const variables = raw.variables ?? {}
  const requiredVariables = Array.isArray(raw.required_variables)
    ? raw.required_variables.filter(
        (name) =>
          typeof name === 'string' && Object.prototype.hasOwnProperty.call(variables, name),
      )
    : []
  const settings: ScriptSettings = {
    ...DEFAULT_SETTINGS,
    ...(raw.settings ?? {}),
    // 采集/截图三态：旧布尔 true/false 归一为 on/off，缺失/null 归一为 follow。
    logcat: normalizeTriState(raw.settings?.logcat),
    network_capture: normalizeTriState(raw.settings?.network_capture),
    device_state: normalizeTriState(raw.settings?.device_state),
    screenshot_on_fail: normalizeTriState(raw.settings?.screenshot_on_fail),
    screenshot_each_step: normalizeTriState(raw.settings?.screenshot_each_step),
    logcat_scope: raw.settings?.logcat_scope === 'app' ? 'app' : 'device',
    logcat_package: String(raw.settings?.logcat_package ?? ''),
    default_rerun_safety:
      rawSafety && RERUN_SAFETY_VALUES.has(rawSafety) ? rawSafety : 'safe',
    // 旧版同时支持 defaults.retry 与 settings.retry；折叠成单一来源。
    retry: raw.settings?.retry ?? raw.defaults?.retry ?? null,
  }
  // 运行边界：旧脚本缺失/null 时保持缺失（不强迫回写 off），仅用户修改后写入。
  if (raw.settings?.boundary == null) delete settings.boundary
  return {
    schema_version: raw.schema_version ?? 1,
    name: raw.name ?? '未命名脚本',
    notes: raw.notes ?? '',
    variables,
    required_variables: requiredVariables,
    settings,
    defaults: { retry: null },
    steps: Array.isArray(raw.steps)
      ? raw.steps.map((step) => ({ ...step, when: step.when ?? null }))
      : [],
  }
}

/** 深拷贝草稿，避免直接修改 vue-query 缓存对象。 */
export function cloneScriptData(data: ScriptData): ScriptData {
  return JSON.parse(JSON.stringify(data)) as ScriptData
}

export function scriptStepCount(script: {
  step_count?: number
  data?: { steps?: unknown } | null
}): number {
  if (typeof script.step_count === 'number') return script.step_count
  return Array.isArray(script.data?.steps) ? script.data.steps.length : 0
}
