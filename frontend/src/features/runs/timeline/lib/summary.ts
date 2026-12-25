// 运行摘要 KPI 卡片：纯数据计算，便于单测（页面只负责渲染）。
import { formatBytes, formatDuration } from '@/lib/format'

import type { RunTimeline } from '../types'
import { isoToMs } from './buckets'

export interface SummaryCard {
  key: string
  label: string
  swatch: string
  value: string
  hint: string
}

export interface SummaryRunMeta {
  started_at?: string | null
  ended_at?: string | null
  total_steps?: number | null
}

export type SummarySource = Pick<RunTimeline, 'run' | 'steps' | 'series' | 'tracks'>

function fpsStats(
  source: SummarySource,
  key: 'app_fps' | 'mirror_fps',
): { avg: number; min: number } | null {
  const values = (source.series[key]?.points ?? [])
    .map((point) => point.value)
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
  if (values.length === 0) return null
  const sum = values.reduce((acc, value) => acc + value, 0)
  return { avg: sum / values.length, min: Math.min(...values) }
}

export function buildSummaryCards(
  data: SummarySource | null,
  run: SummaryRunMeta | null,
): SummaryCard[] {
  if (!data && !run) return []
  const startMs = isoToMs(data?.run.range.start ?? run?.started_at ?? null)
  const endMs = isoToMs(data?.run.range.end ?? run?.ended_at ?? null)
  const durationText =
    startMs !== null && endMs !== null ? formatDuration(Math.max(0, endMs - startMs)) : '—'

  const steps = data?.steps ?? []
  const passed = steps.filter((step) => step.status === 'passed').length
  const failed = steps.filter((step) => step.status === 'failed' || step.status === 'error').length
  const skipped = steps.filter((step) => step.status === 'skipped').length
  const totalSteps = steps.length || run?.total_steps || 0
  const passRate = totalSteps > 0 ? Math.round((passed / totalSteps) * 100) : 0

  const appFps = data ? fpsStats(data, 'app_fps') : null
  const mirrorFps = data ? fpsStats(data, 'mirror_fps') : null
  // 应用渲染帧率（SurfaceFlinger timestats）优先；无应用帧率采样时回退镜像输出帧率。
  const primaryFps = appFps ?? mirrorFps
  const fpsHintParts: string[] = []
  if (primaryFps) fpsHintParts.push(`最低 ${primaryFps.min.toFixed(1)}`)
  if (appFps && mirrorFps) {
    fpsHintParts.push(`镜像 均 ${mirrorFps.avg.toFixed(1)} / 最低 ${mirrorFps.min.toFixed(1)}`)
  }

  const memoryPoints = data?.tracks.memory?.points ?? []
  const pssValues = memoryPoints
    .map((point) => Number(point.pss_kb))
    .filter((value) => Number.isFinite(value))
  const memoryAvg =
    pssValues.length > 0
      ? formatBytes((pssValues.reduce((acc, value) => acc + value, 0) / pssValues.length) * 1024)
      : '—'
  const memoryPeak = pssValues.length > 0 ? formatBytes(Math.max(...pssValues) * 1024) : '—'

  const batteryPoints = data?.tracks.battery?.points ?? []
  const levels = batteryPoints
    .map((point) => Number(point.level))
    .filter((value) => Number.isFinite(value))
  const batteryDelta = levels.length > 1 ? levels[levels.length - 1]! - levels[0]! : null

  return [
    {
      key: 'duration',
      label: '运行时长',
      swatch: '',
      value: durationText,
      hint: totalSteps > 0 ? `共 ${totalSteps} 个节点` : '无节点数据',
    },
    {
      key: 'steps',
      label: '节点结果',
      swatch: '',
      value: `${passed} 通过 / ${failed} 失败`,
      hint: `通过率 ${passRate}%${skipped > 0 ? ` · 跳过 ${skipped}` : ''}`,
    },
    {
      key: 'fps',
      label: '帧率 (fps)',
      swatch: appFps ? 'app' : mirrorFps ? 'mirror' : '',
      value: primaryFps ? `平均 ${primaryFps.avg.toFixed(1)}` : '—',
      hint: fpsHintParts.length > 0 ? fpsHintParts.join(' · ') : '本次运行无帧率采样',
    },
    {
      key: 'memory',
      label: '运存占用 (PSS)',
      swatch: memoryPoints.length > 0 ? 'track-memory' : '',
      value: memoryAvg === '—' ? '—' : `平均 ${memoryAvg}`,
      hint:
        memoryPoints.length > 0
          ? `最大 ${memoryPeak} · ${memoryPoints.length} 个采样点`
          : '本次运行无内存采样',
    },
    {
      key: 'battery',
      label: '电量',
      swatch: levels.length > 0 ? 'track-battery' : '',
      value: levels.length > 0 ? `${levels[0]}% → ${levels[levels.length - 1]}%` : '—',
      hint:
        batteryDelta !== null
          ? `变化 ${batteryDelta > 0 ? '+' : ''}${batteryDelta}%`
          : '本次运行无电量采样',
    },
  ]
}
