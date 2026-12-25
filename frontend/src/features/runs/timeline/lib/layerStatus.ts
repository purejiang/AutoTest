// 采集覆盖条的展示模型：正常层用圆点+汇总计数表达，不逐条重复「已采集」。
import { formatTime } from '@/lib/format'

import {
  GAP_REASON_LABEL,
  LAYER_STATE_LABEL,
  TIMELINE_LAYERS,
  type RunTimeline,
  type TimelineLayerState,
} from '../types'

/** 列表内联后缀：available 由实心绿点表达，不再重复状态词。 */
const SHORT_STATE_LABEL: Record<TimelineLayerState, string> = {
  available: '',
  not_enabled: '未开启',
  unsupported: '不支持',
  failed: '采集失败',
  empty: '范围内无记录',
}

/**
 * 视觉档位（颜色 + 圆点形状双编码）：
 * - ok：实心绿点，已采集
 * - muted：空心灰点，未开启 / 不支持 / 当前窗口无记录（均非故障）
 * - fail：实心红点，仅采集失败使用
 */
export type LayerTone = 'ok' | 'muted' | 'fail'

const LAYER_TONE: Record<TimelineLayerState, LayerTone> = {
  available: 'ok',
  not_enabled: 'muted',
  unsupported: 'muted',
  failed: 'fail',
  empty: 'muted',
}

export interface LayerStatusItem {
  key: string
  name: string
  state: TimelineLayerState
  tone: LayerTone
  stateText: string
  tooltip: string
}

function reasonLabel(reason: string): string {
  if (reason === 'fallback_device_state') return '数据来自设备状态兜底'
  return GAP_REASON_LABEL[reason] ?? reason
}

export function buildLayerStatusItems(data: RunTimeline): LayerStatusItem[] {
  return TIMELINE_LAYERS.map((meta) => {
    const layer = data.layers[meta.key]
    const state = layer?.state ?? 'not_enabled'
    const reason = layer?.reason?.trim() ?? ''
    const coverage = layer?.coverage ?? []

    const lines = [`${meta.label}：${LAYER_STATE_LABEL[state]}`]
    // unsupported 的原因与状态文案同义，不重复追加；其余已知枚举转中文，未知错误原文展示。
    if (reason && !(state === 'unsupported' && reason === 'unsupported')) {
      lines.push(`说明：${reasonLabel(reason)}`)
    }
    if (coverage.length > 0) {
      const first = coverage[0]!
      const last = coverage[coverage.length - 1]!
      lines.push(`覆盖：${formatTime(first.start)} ~ ${formatTime(last.end)}`)
    }

    return {
      key: meta.key,
      name: meta.label,
      state,
      tone: LAYER_TONE[state],
      stateText: SHORT_STATE_LABEL[state],
      tooltip: lines.join('\n'),
    }
  })
}
