// 脚本列表的纯逻辑：筛选选项、行 meta 文案、平均耗时聚合（不依赖 Vue，便于单测）。
// 来源 / 运行结果筛选与排序都在服务端、分页之前生效（GET /scripts?source=&result=&sort=），
// chip 计数来自 GET /scripts/facets（每个维度在「其他筛选生效」的集合上计数）。
import { runDurationMs } from '@/lib/format'
import type { ScriptFacets, ScriptRunResult, ScriptSort, ScriptSource } from '@/types/api'

import { scriptStepCount } from '../nodeDefaults'

export type ScriptSourceFilter = 'all' | ScriptSource

/** 筛选 chip 顺序与来源标签保持一致（sourceMeta 的文案）；restored 也保留，避免快照脚本只能靠「全部」看到。 */
export const SCRIPT_SOURCE_FILTERS: ReadonlyArray<{ value: ScriptSourceFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'manual', label: '手动' },
  { value: 'mirror', label: '镜像录制' },
  { value: 'physical', label: '真机录制' },
  { value: 'imported', label: '导入' },
  { value: 'restored', label: '快照恢复' },
]

/** 排序下拉（服务端）；默认「最近修改」与历史顺序一致。 */
export const SCRIPT_SORT_OPTIONS: ReadonlyArray<{ value: ScriptSort; label: string }> = [
  { value: 'updated_desc', label: '最近修改' },
  { value: 'updated_asc', label: '最早修改' },
  { value: 'name', label: '名称' },
  { value: 'last_run_desc', label: '最近运行' },
]

/** 结果 chips 的计数（含「全部」= 各桶之和 = 当前搜索 + 来源筛选下的总数）；接口未返回时全 0。 */
export function facetResultCounts(facets: ScriptFacets | null | undefined): Record<ScriptRunResultFilter, number> {
  const results = facets?.results
  return {
    all: results ? Object.values(results).reduce((sum, count) => sum + count, 0) : 0,
    success: results?.success ?? 0,
    partial: results?.partial ?? 0,
    failed: results?.failed ?? 0,
    draft: results?.draft ?? 0,
  }
}

/** 来源筛选项的计数（含「全部」= 各来源之和 = 当前搜索 + 结果筛选下的总数）。 */
export function facetSourceCounts(
  facets: ScriptFacets | null | undefined,
): Record<ScriptSourceFilter, number> {
  const sources = facets?.sources
  return {
    all: sources ? Object.values(sources).reduce((sum, count) => sum + count, 0) : 0,
    manual: sources?.manual ?? 0,
    mirror: sources?.mirror ?? 0,
    physical: sources?.physical ?? 0,
    imported: sources?.imported ?? 0,
    restored: sources?.restored ?? 0,
  }
}

export interface ScriptMetaCounts {
  steps: number
  variables: number
  subScripts: number
}

type ScriptMetaSource = {
  step_count?: number
  variable_count?: number
  sub_script_count?: number
  data?: {
    steps?: unknown[] | null
    variables?: Record<string, string> | null
  } | null
}

/** 行内 meta 计数：步骤 / 变量 / 子脚本（优先用后端摘要字段，旧响应缺字段时退回 data）。 */
export function scriptMetaCounts(script: ScriptMetaSource): ScriptMetaCounts {
  const steps = scriptStepCount(script)
  const variables =
    typeof script.variable_count === 'number'
      ? script.variable_count
      : Object.keys(script.data?.variables ?? {}).length
  let subScripts = script.sub_script_count
  if (typeof subScripts !== 'number') {
    subScripts = Array.isArray(script.data?.steps)
      ? script.data.steps.filter(
          (step) => Boolean(step) && typeof step === 'object' && (step as { type?: string }).type === 'sub_script',
        ).length
      : 0
  }
  return { steps, variables, subScripts }
}

/** 列表行副标题：`24 步 · 3 变量 · 子脚本 1`；无变量时写「无变量」。 */
/** 脚本 ID 展示：新 id（12 位）原样显示；旧 32 位 id 截断，完整值放 title / 复制。 */
export function displayScriptId(id: string, maxLength = 16): string {
  const value = String(id ?? '')
  return value.length > maxLength ? `${value.slice(0, 12)}…` : value
}

export function scriptMetaText(script: ScriptMetaSource): string {
  const { steps, variables, subScripts } = scriptMetaCounts(script)
  const parts = [`${steps} 步`, variables > 0 ? `${variables} 变量` : '无变量']
  if (subScripts > 0) parts.push(`子脚本 ${subScripts}`)
  return parts.join(' · ')
}

/** 一次运行样本；只取算耗时需要的字段（Run 与脚本 last_run 都能直接传入）。 */
export interface RunDurationSample {
  id?: number | null
  script_id?: string | null
  started_at?: string | null
  ended_at?: string | null
  summary?: { duration_ms?: number } | null
}

/**
 * 按脚本聚合平均耗时（ms）。
 *
 * 数据源是最近 N 条运行记录（同一 run 只计一次，last_run 兜底），不是后端统计值；
 * 没有可用耗时的脚本不出现在结果里，UI 据此显示「—」（有数据才显示）。
 */
export function averageDurationsByScript(
  samples: readonly RunDurationSample[],
): Record<string, number> {
  const seenRunIds = new Set<number>()
  const buckets = new Map<string, { total: number; count: number }>()
  for (const sample of samples) {
    const scriptId = sample.script_id
    if (!scriptId) continue
    if (typeof sample.id === 'number') {
      if (seenRunIds.has(sample.id)) continue
      seenRunIds.add(sample.id)
    }
    const duration = runDurationMs(sample)
    if (duration === null || !Number.isFinite(duration) || duration <= 0) continue
    const bucket = buckets.get(scriptId) ?? { total: 0, count: 0 }
    bucket.total += duration
    bucket.count += 1
    buckets.set(scriptId, bucket)
  }
  const result: Record<string, number> = {}
  for (const [scriptId, bucket] of buckets) {
    result[scriptId] = Math.round(bucket.total / bucket.count)
  }
  return result
}
// ---------------------------------------------------------------- 运行结果筛选（chips）
// 与 mockup 一致：全部 / 成功 / 部分通过 / 失败 / 草稿；只看脚本最近一次运行。
// 桶口径与后端 run_status.py 一致（契约 §7.2）：success=succeeded；
// failed=failed/aborted/stopped/interrupted；草稿 = 从未运行；运行中等活跃态只归入「全部」。
export type ScriptRunResultFilter = 'all' | ScriptRunResult

export const SCRIPT_RUN_RESULT_FILTERS: ReadonlyArray<{
  value: ScriptRunResultFilter
  label: string
}> = [
  { value: 'all', label: '全部' },
  { value: 'success', label: '成功' },
  { value: 'partial', label: '部分通过' },
  { value: 'failed', label: '失败' },
  { value: 'draft', label: '草稿' },
]

type LastRunLike = { status?: string | null } | null | undefined

/** 最近一次运行归一到一个结果桶；运行中/排队中返回 null（只属于「全部」）。 */
export function scriptRunResultBucket(
  lastRun: LastRunLike,
): Exclude<ScriptRunResultFilter, 'all'> | null {
  if (!lastRun) return 'draft'
  switch (lastRun.status) {
    case 'succeeded':
      return 'success'
    case 'partial':
      return 'partial'
    case 'failed':
    case 'aborted':
    case 'stopped':
    case 'interrupted':
      return 'failed'
    default:
      return null
  }
}

// ---------------------------------------------------------------- 列表/页头格式化
/** 最近运行时间：今天 09:42 / 昨天 18:02 / 11-30 20:10（与 mockup 一致）。 */
export function formatRunTimestamp(
  value: string | null | undefined,
  now: Date = new Date(),
): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  const pad = (input: number): string => String(input).padStart(2, '0')
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const timestamp = date.getTime()
  const diffMinutes = Math.floor((now.getTime() - timestamp) / 60_000)
  if (diffMinutes >= 0 && diffMinutes < 60) {
    return diffMinutes <= 0 ? '刚刚' : `${diffMinutes} 分钟前`
  }
  if (timestamp >= startOfToday) return `今天 ${time}`
  if (timestamp >= startOfToday - 24 * 60 * 60 * 1000) return `昨天 ${time}`
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}`
}

/** 平均耗时：52s / 2m 18s / 1h 02m（mockup 的紧凑写法，不带空格）。 */
export function formatDurationShort(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(Number(ms))) return '—'
  const total = Math.max(0, Math.round(Number(ms)))
  if (total < 1000) return `${total}ms`
  const seconds = Math.round(total / 1000)
  if (seconds < 60) return `${seconds}s`
  const mins = Math.floor(seconds / 60)
  const rest = seconds % 60
  if (mins < 60) return `${mins}m ${String(rest).padStart(2, '0')}s`
  const hours = Math.floor(mins / 60)
  return `${hours}h ${String(mins % 60).padStart(2, '0')}m`
}

// ---------------------------------------------------------------- 页头聚合（当前页/最近样本）
/** 当前页脚本平均步骤数（四舍五入；空列表为 0）。 */
export function averageStepCount(scripts: readonly ScriptMetaSource[]): number {
  if (scripts.length === 0) return 0
  const total = scripts.reduce((sum, script) => sum + scriptStepCount(script), 0)
  return Math.round(total / scripts.length)
}

type RunTimestampLike = { created_at?: string | null; started_at?: string | null }

/** 最近运行样本里「今天」的次数（用于页头 meta，样本不足时只是最近记录里的今日数）。 */
export function countRunsToday(runs: readonly RunTimestampLike[], now: Date = new Date()): number {
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const endOfToday = startOfToday + 24 * 60 * 60 * 1000
  let count = 0
  for (const run of runs) {
    const raw = run.created_at ?? run.started_at
    if (!raw) continue
    const timestamp = new Date(raw).getTime()
    if (Number.isNaN(timestamp)) continue
    if (timestamp >= startOfToday && timestamp < endOfToday) count += 1
  }
  return count
}

/** 通过率（%）：只统计已结束的运行，succeeded 记通过；没有已结束运行时返回 null。 */
export function runPassRate(
  runs: readonly { status?: string | null }[],
): number | null {
  let passed = 0
  let finished = 0
  for (const run of runs) {
    const bucket = scriptRunResultBucket(run)
    if (bucket === null || bucket === 'draft') continue
    finished += 1
    if (bucket === 'success') passed += 1
  }
  if (finished === 0) return null
  return Math.round((passed / finished) * 100)
}

// ---------------------------------------------------------------- 子脚本联动提示
type StepLike = {
  type?: string | null
  params?: { script_id?: unknown } | null
}

/**
 * 表格下方的 warning hint：当前页里第一个「引用子脚本」的父子关系。
 * 子脚本不在当前页时退回显示 id（不 PS 名称）。
 */
export function findSubScriptReferenceHint(
  scripts: readonly {
    id: string
    name?: string | null
    data?: { steps?: unknown[] | null } | null
  }[],
): string | null {
  const nameById = new Map(scripts.map((script) => [script.id, script.name || script.id]))
  for (const parent of scripts) {
    const steps = Array.isArray(parent.data?.steps) ? (parent.data.steps as StepLike[]) : []
    for (const step of steps) {
      if (!step || step.type !== 'sub_script') continue
      const childId = typeof step.params?.script_id === 'string' ? step.params.script_id : ''
      if (!childId) continue
      const childName = nameById.get(childId) ?? childId
      return `「${parent.name || parent.id}」引用了子脚本「${childName}」，修改子脚本会同时影响父脚本的步骤数。`
    }
  }
  return null
}
