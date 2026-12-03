// 脚本列表的纯逻辑：来源筛选、行 meta 文案、平均耗时聚合（不依赖 Vue，便于单测）。
// 注意：来源筛选是「当前页」前端过滤，后端未提供 source 查询参数，UI 必须标注仅当前页。
import { runDurationMs } from '@/lib/format'
import type { ScriptSource } from '@/types/api'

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

/** 当前页脚本按来源过滤；不修改入参。 */
export function filterScriptsBySource<T extends { source?: ScriptSource | null }>(
  scripts: readonly T[],
  filter: ScriptSourceFilter,
): T[] {
  if (filter === 'all') return [...scripts]
  return scripts.filter((script) => script.source === filter)
}

export interface ScriptMetaCounts {
  steps: number
  variables: number
  subScripts: number
}

type ScriptMetaSource = {
  step_count?: number
  data?: {
    steps?: unknown[] | null
    variables?: Record<string, string> | null
  } | null
}

/** 行内 meta 计数：步骤 / 变量 / 子脚本（旧脚本缺字段时逐项兜底）。 */
export function scriptMetaCounts(script: ScriptMetaSource): ScriptMetaCounts {
  const steps = scriptStepCount(script)
  const variables = Object.keys(script.data?.variables ?? {}).length
  const subScripts = Array.isArray(script.data?.steps)
    ? script.data.steps.filter(
        (step) => Boolean(step) && typeof step === 'object' && (step as { type?: string }).type === 'sub_script',
      ).length
    : 0
  return { steps, variables, subScripts }
}

/** 列表行副标题：`24 步 · 3 变量 · 子脚本 1`；无变量时写「无变量」。 */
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