// 图表视觉配置：只负责绘制，不承载选窗与取证逻辑。
//
// 所有曲线叠加在同一张图里：x 轴固定为时间，y 轴按指标各自独立
// （帧率 / 内存 / 电量 / 存储 / 卡顿率 …），通过标签开关控制显示哪些曲线。
import type {
  TimelineNode,
  TimelineSeries,
  TimelineStep,
  TimelineTrack,
} from '../types'

import { isoToMs } from './buckets'
import { splitByGaps } from './gaps'

export interface ChartPalette {
  accent: string
  info: string
  pass: string
  warn: string
  fail: string
  ink: string
  muted: string
  line: string
  lineSoft: string
  panel: string
  accentSoft: string
  failSoft: string
}

export interface ChartInput {
  series: Partial<Record<'app_fps' | 'mirror_fps', TimelineSeries>>
  visibleMetrics: { app_fps: boolean; mirror_fps: boolean }
  /** 设备指标曲线开关（memory/battery/storage/janky）；缺省全部可见。 */
  visibleTracks?: Record<string, boolean>
  /** 当前选中的节点：高亮对应步骤色块与节点散点。 */
  selectedStepId?: string | null
  tracks: Record<string, TimelineTrack>
  steps: TimelineStep[]
  nodes: {
    failures: TimelineNode[]
    screenshots: TimelineNode[]
    network_density: TimelineNode[]
  }
}

export function stepStatusColor(palette: ChartPalette, status: string): string {
  if (status === 'failed' || status === 'error') return palette.fail
  if (status === 'skipped') return palette.warn
  return palette.pass
}

export const TRACK_META: Record<string, { label: string; fields: Array<{ key: string; label: string }> }> = {
  memory: { label: '内存', fields: [{ key: 'pss_kb', label: 'PSS' }, { key: 'rss_kb', label: 'RSS' }] },
  battery: { label: '电量', fields: [{ key: 'level', label: '电量' }] },
  storage: { label: '存储', fields: [{ key: 'use_pct', label: '使用率' }, { key: 'free_kb', label: '空闲' }] },
  janky: { label: '卡顿率', fields: [{ key: 'value', label: '卡顿率' }] },
}

const TRACK_COLOR_KEY: Record<string, keyof ChartPalette> = {
  memory: 'accent',
  battery: 'pass',
  storage: 'info',
  janky: 'fail',
}

const CHART_HEIGHT = 440
const GRID_TOP = 32
const GRID_HEIGHT = 330

function axisTimeLabel(value: number): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function fullTimeLabel(value: number): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${axisTimeLabel(value)}`
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function stepStatusLabel(status: string): string {
  return ({ passed: '通过', failed: '失败', error: '错误', skipped: '跳过' } as Record<string, string>)[status] ?? status
}

function tooltipDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`
  return `${Math.floor(ms / 60_000)}m ${Math.floor((ms % 60_000) / 1000)}s`
}

function inferSeriesUnit(name: string): string {
  if (name.includes('帧率')) return 'fps'
  if (name.includes('使用率') || name.startsWith('电量') || name.startsWith('卡顿率')) return '%'
  if (name.startsWith('内存') || name.startsWith('存储')) return 'kb'
  if (name === '连接记录') return '条'
  return ''
}

function formatTooltipValue(value: number, unit: string): string {
  if (unit === 'fps') return `${value.toFixed(1)} fps`
  if (unit === '%') return `${Math.round(value * 10) / 10}%`
  if (unit === 'kb') {
    if (Math.abs(value) >= 1024 * 1024) return `${(value / 1024 / 1024).toFixed(2)} GB`
    if (Math.abs(value) >= 1024) return `${(value / 1024).toFixed(1)} MB`
    return `${Math.round(value)} KB`
  }
  return `${Math.round(value * 100) / 100}${unit ? ` ${unit}` : ''}`
}

export function chartHeight(_trackKeys: string[]): number {
  return CHART_HEIGHT
}

export function buildChartOption(input: ChartInput, palette: ChartPalette): Record<string, unknown> {
  const trackKeys = Object.keys(input.tracks).filter(
    (key) =>
      TRACK_META[key] &&
      (input.tracks[key]?.points?.length ?? 0) > 0 &&
      (input.visibleTracks?.[key] ?? true),
  )

  const metricConfig = [
    { key: 'app_fps' as const, label: '应用渲染帧率', color: palette.accent },
    { key: 'mirror_fps' as const, label: '镜像输出帧率', color: palette.info },
  ]
  const activeMetrics = metricConfig.filter((cfg) => {
    if (!input.visibleMetrics[cfg.key]) return false
    const item = input.series[cfg.key]
    return Boolean(item && (item.points?.length ?? 0) > 0)
  })
  const networkDensity = input.nodes.network_density ?? []

  // 单绘图区：x 轴固定为时间；y 轴按可见指标逐个创建，左右交替并偏移避免重叠。
  const grids: Array<Record<string, unknown>> = [
    { left: 66, right: 66, top: GRID_TOP, height: GRID_HEIGHT, containLabel: false },
  ]
  const xAxes: Array<Record<string, unknown>> = [
    {
      type: 'time',
      gridIndex: 0,
      name: '时间',
      nameLocation: 'middle',
      nameGap: 28,
      nameTextStyle: { color: palette.muted, fontSize: 10 },
      axisLine: { lineStyle: { color: palette.line } },
      axisTick: { show: false },
      axisLabel: {
        color: palette.muted,
        fontSize: 11,
        show: true,
        hideOverlap: true,
        formatter: axisTimeLabel,
      },
      splitLine: { show: false },
    },
  ]
  const yAxes: Array<Record<string, unknown>> = []
  const series: Array<Record<string, unknown>> = []
  /** 供 tooltip 给每条曲线追加正确单位。 */
  const seriesUnits = new Map<string, string>()

  function stepMarkAreaData(): Array<[Record<string, unknown>, Record<string, unknown>]> {
    return input.steps.map((step) => {
      const failed = step.status === 'failed' || step.status === 'error'
      const selected = Boolean(input.selectedStepId && step.step_id === input.selectedStepId)
      return [
        {
          xAxis: isoToMs(step.started_at),
          itemStyle: {
            color: failed ? palette.failSoft : palette.accentSoft,
            ...(selected
              ? { borderColor: failed ? palette.fail : palette.accent, borderWidth: 1.5 }
              : {}),
          },
        },
        { xAxis: isoToMs(step.ended_at) },
      ]
    })
  }

  let visibleAxisCount = 0
  function addYAxis(name: string, options: { hidden?: boolean; showSplitLine?: boolean } = {}): number {
    const index = yAxes.length
    const hidden = options.hidden ?? false
    const side = visibleAxisCount % 2 === 0 ? 'left' : 'right'
    const offset = Math.floor(visibleAxisCount / 2) * 50
    yAxes.push({
      type: 'value',
      gridIndex: 0,
      name,
      position: hidden ? 'right' : side,
      offset: hidden ? 0 : offset,
      show: !hidden,
      nameTextStyle: { color: palette.muted, fontSize: 10 },
      axisLabel: { color: palette.muted, fontSize: 10 },
      splitLine: {
        show: Boolean(options.showSplitLine) && !hidden,
        lineStyle: { color: palette.lineSoft, type: 'dashed' },
      },
      min: 0,
    })
    if (!hidden) visibleAxisCount += 1
    return index
  }

  let fpsAxisIndex: number | null = null
  if (activeMetrics.length > 0) {
    const unit = activeMetrics[0] && input.series[activeMetrics[0].key]?.unit
    fpsAxisIndex = addYAxis(`帧率${unit ? ` (${unit})` : ''}`, { showSplitLine: true })
  }

  const trackAxisIndex: Record<string, number> = {}
  for (const key of trackKeys) {
    const unit = input.tracks[key]?.unit
    trackAxisIndex[key] = addYAxis(`${TRACK_META[key].label}${unit ? ` (${unit})` : ''}`, {
      showSplitLine: visibleAxisCount === 0,
    })
  }

  let densityAxisIndex: number | null = null
  if (networkDensity.length > 0) {
    densityAxisIndex = addYAxis('连接量', { hidden: true })
  }

  // 所有曲线都没开时也保留一个 y 轴，供步骤带/节点标注落在图内。
  if (yAxes.length === 0) {
    addYAxis('', { hidden: true })
  }
  const primaryAxisIndex = fpsAxisIndex ?? trackAxisIndex[trackKeys[0] ?? ''] ?? 0

  let hasMarkerHost = false
  for (const cfg of activeMetrics) {
    const item = input.series[cfg.key]
    if (!item) continue
    const segments = splitByGaps(item.points, item.gaps)
    for (const segment of segments) {
      const unit = item.unit || 'fps'
      seriesUnits.set(cfg.label, unit)
      const seriesItem: Record<string, unknown> = {
        name: cfg.label,
        type: 'line',
        xAxisIndex: 0,
        yAxisIndex: fpsAxisIndex ?? primaryAxisIndex,
        showSymbol: segment.length <= 200,
        symbolSize: 4,
        connectNulls: false,
        lineStyle: { color: cfg.color, width: 1.8 },
        itemStyle: { color: cfg.color },
        emphasis: { focus: 'series' },
        data: segment.map((p) => [isoToMs(p.ts), p.value]),
        z: 3,
      }
      if (!hasMarkerHost) {
        hasMarkerHost = true
        seriesItem.markArea = {
          silent: true,
          data: stepMarkAreaData(),
        }
        seriesItem.markPoint = {
          symbolSize: 9,
          data: input.nodes.screenshots.map((node) => ({
            xAxis: isoToMs(node.ts),
            yAxis: 0,
            symbol: 'triangle',
            itemStyle: { color: palette.pass },
            name: `截图：${node.name ?? ''}`,
          })),
        }
      }
      series.push(seriesItem)
    }
  }
  if (!hasMarkerHost) {
    // 无帧率曲线时仍需绘制步骤带与截图标记
    series.push({
      name: '标注',
      type: 'line',
      xAxisIndex: 0,
      yAxisIndex: primaryAxisIndex,
      data: [],
      silent: true,
      markArea: {
        silent: true,
        data: stepMarkAreaData(),
      },
      markPoint: {
        symbolSize: 9,
        data: input.nodes.screenshots.map((node) => ({
          xAxis: isoToMs(node.ts),
          yAxis: 0,
          symbol: 'triangle',
          itemStyle: { color: palette.pass },
          name: `截图：${node.name ?? ''}`,
        })),
      },
    })
  }

  series.push({
    name: '节点',
    type: 'scatter',
    xAxisIndex: 0,
    yAxisIndex: primaryAxisIndex,
    symbolSize: 11,
    clip: false,
    z: 8,
    cursor: 'pointer',
    data: input.steps
      .map((step) => {
        const start = isoToMs(step.started_at)
        const end = isoToMs(step.ended_at)
        if (start === null || end === null) return null
        const selected = Boolean(input.selectedStepId && step.step_id === input.selectedStepId)
        return {
          value: [Math.round((start + end) / 2), 0],
          symbolSize: selected ? 15 : 11,
          itemStyle: {
            color: stepStatusColor(palette, step.status),
            borderColor: selected ? palette.ink : palette.panel,
            borderWidth: selected ? 2.5 : 1.5,
          },
          step,
        }
      })
      .filter((item) => item !== null),
  })

  if (densityAxisIndex !== null) {
    seriesUnits.set('连接记录', '条')
    series.push({
      name: '连接记录',
      type: 'bar',
      xAxisIndex: 0,
      yAxisIndex: densityAxisIndex,
      barMaxWidth: 14,
      itemStyle: { color: palette.info, opacity: 0.45 },
      data: networkDensity.map((bucket) => [isoToMs(bucket.start), bucket.count ?? 0]),
    })
  }

  for (const key of trackKeys) {
    const color = palette[TRACK_COLOR_KEY[key] ?? 'accent']
    TRACK_META[key].fields.forEach((field, fieldIndex) => {
      const seriesName = `${TRACK_META[key].label} · ${field.label}`
      const rawUnit = input.tracks[key]?.unit ?? ''
      seriesUnits.set(seriesName, key === 'storage' && field.key === 'use_pct' ? '%' : rawUnit)
      series.push({
        name: seriesName,
        type: 'line',
        xAxisIndex: 0,
        yAxisIndex: trackAxisIndex[key],
        showSymbol: false,
        connectNulls: false,
        lineStyle: {
          width: 1.4,
          color,
          opacity: fieldIndex === 0 ? 0.9 : 0.55,
          type: fieldIndex === 0 ? 'solid' : 'dashed',
        },
        itemStyle: { color },
        data: (input.tracks[key].points ?? [])
          .map((point) => [isoToMs(String(point.ts ?? '')), point[field.key]])
          .filter((pair) => pair[0] !== null && typeof pair[1] === 'number'),
      })
    })
  }

  // 同侧多个 y 轴需要额外边距，避免轴名/刻度被裁掉。
  const axesPerSide = Math.max(1, Math.ceil(Math.max(1, visibleAxisCount) / 2))
  const axisMargin = 66 + (axesPerSide - 1) * 52
  grids[0].left = axisMargin
  grids[0].right = axisMargin

  return {
    animation: false,
    backgroundColor: 'transparent',
    textStyle: { color: palette.ink, fontFamily: 'var(--font)' },
    grid: grids,
    xAxis: xAxes,
    yAxis: yAxes,
    dataZoom: [
      { type: 'inside', xAxisIndex: 0, filterMode: 'none', zoomOnMouseWheel: 'shift', moveOnMouseMove: true },
      {
        type: 'slider',
        xAxisIndex: 0,
        filterMode: 'none',
        height: 20,
        bottom: 4,
        borderColor: palette.line,
        fillerColor: palette.accentSoft,
        handleStyle: { color: palette.accent },
        textStyle: { color: palette.muted },
      },
    ],
    brush: {
      xAxisIndex: 0,
      brushType: 'lineX',
      brushMode: 'single',
      transformable: false,
      removeOnClick: false,
      brushStyle: { color: palette.accentSoft, borderColor: palette.accent, borderWidth: 1 },
    },
    toolbox: {
      right: 12,
      top: 0,
      itemSize: 14,
      iconStyle: { borderColor: palette.muted },
      feature: {
        brush: { type: ['lineX', 'clear'], title: { lineX: '框选时间窗', clear: '清除框选' } },
        dataZoom: { title: { reset: '重置缩放', zoom: '缩放' } },
      },
    },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'line', lineStyle: { color: palette.line } },
      backgroundColor: palette.panel,
      borderColor: palette.line,
      textStyle: { color: palette.ink, fontSize: 12 },
      confine: true,
      formatter: (raw: unknown): string => {
        const params = (Array.isArray(raw) ? raw : [raw]) as Array<Record<string, unknown>>
        if (params.length === 0) return ''
        const first = params[0] ?? {}
        let ts: number | null = null
        if (typeof first.axisValue === 'number') ts = first.axisValue
        else if (Array.isArray(first.value) && typeof first.value[0] === 'number') ts = first.value[0]
        const rows: string[] = []
        for (const param of params) {
          const name = String(param.seriesName ?? '')
          if (!name || name === '标注') continue
          const marker = typeof param.marker === 'string' ? param.marker : ''
          if (name === '节点') {
            const step = (param.data as { step?: TimelineStep } | undefined)?.step
            if (!step) continue
            rows.push(
              `${marker}<b>${escapeHtml(step.name)}</b> · ${stepStatusLabel(step.status)} · ${tooltipDuration(step.duration_ms)}`,
            )
            continue
          }
          let value: number | null = null
          if (Array.isArray(param.value) && typeof param.value[1] === 'number') value = param.value[1]
          else if (typeof param.value === 'number') value = param.value
          if (value === null || !Number.isFinite(value)) continue
          const unit = seriesUnits.get(name) ?? inferSeriesUnit(name)
          rows.push(`${marker}${escapeHtml(name)} <b>${formatTooltipValue(value, unit)}</b>`)
        }
        if (rows.length === 0) return ''
        const time = ts !== null ? `<div style="font-weight:600;margin-bottom:3px">${fullTimeLabel(ts)}</div>` : ''
        return `${time}<div style="line-height:1.7">${rows.join('<br/>')}</div>`
      },
    },
    series,
  }
}
