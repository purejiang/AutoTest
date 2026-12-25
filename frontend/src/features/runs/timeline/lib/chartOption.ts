// 图表视觉配置：只负责绘制，不承载选窗与取证逻辑。
//
// 所有曲线叠加在同一张图里：x 轴固定为时间，y 轴按指标各自独立
// （帧率 / 内存 / 电量 / 存储 / 卡顿率 …），通过标签开关控制显示哪些曲线。
import type {
  TimelineNode,
  TimelineRange,
  TimelineSeries,
  TimelineStep,
  TimelineTrack,
} from '../types'

import { isoToMs } from './buckets'
import { splitByGaps } from './gaps'
import { buildStepLanes, execWindowMs, stepFullWindowMs, type StepLaneItem } from './stepSegments'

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
  /** 主图与泳道共用的 dataZoom 百分比（0~100），数据刷新时保持不变。 */
  zoomPercent?: { start: number; end: number }
  /** 右侧详情当前对应的证据时间窗（在图上画虚线高亮框，不改变主图缩放 domain）。 */
  selectionRange?: TimelineRange | null
  tracks: Record<string, TimelineTrack>
  /** 运行完整时间范围：主时间轴与底部步骤泳道共用同一 domain，保证缩放严格同步。 */
  range?: TimelineRange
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
  memory: 'warn',
  battery: 'pass',
  storage: 'info',
  janky: 'fail',
}

const CHART_HEIGHT = 440
// 顶部 0–20px 留给 toolbox 缩放/框选图标，30–44px 留给 Y 轴名称，避免二者与刻度重叠。
const GRID_TOP = 48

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

  // 主绘图区（曲线）+ 底部 X 轴下方的步骤泳道：共用左右边距和同一时间 domain，泳道保持扁平。
  const laneLayout = buildStepLanes(input.steps)
  const laneHeight = laneLayout.laneCount * 14
  const laneBottom = 30
  const mainBottom = laneBottom + laneHeight + 34
  const grids: Array<Record<string, unknown>> = [
    { left: 66, right: 66, top: GRID_TOP, bottom: mainBottom, containLabel: false },
    { left: 66, right: 66, bottom: laneBottom, height: laneHeight, containLabel: false },
  ]
  const rangeStartMs = isoToMs(input.range?.start ?? null)
  const rangeEndMs = isoToMs(input.range?.end ?? null)
  const hasDomain =
    rangeStartMs !== null && rangeEndMs !== null && rangeEndMs > rangeStartMs
  const domainProps = hasDomain ? { min: rangeStartMs, max: rangeEndMs } : {}
  // 显式关闭 containShape 与 boundaryGap：主轴含「连接记录」bar 时，ECharts 默认 containShape=true
  // 会在全窗口下把主轴映射区间左右各扩半根柱宽，导致主轴色带与泳道条错位（越靠左偏得越多）。
  const xAxes: Array<Record<string, unknown>> = [
    {
      type: 'time',
      gridIndex: 0,
      ...domainProps,
      containShape: false,
      boundaryGap: false,
      axisLine: { lineStyle: { color: palette.line } },
      axisTick: { show: false },
      axisLabel: {
        color: palette.muted,
        fontSize: 11,
        show: true,
        margin: 10,
        hideOverlap: true,
        formatter: axisTimeLabel,
      },
      splitLine: { show: false },
    },
    {
      type: 'time',
      gridIndex: 1,
      ...domainProps,
      containShape: false,
      boundaryGap: false,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { show: false },
      splitLine: { show: false },
    },
  ]
  const yAxes: Array<Record<string, unknown>> = []
  const series: Array<Record<string, unknown>> = []
  /** 供 tooltip 给每条曲线追加正确单位。 */
  const seriesUnits = new Map<string, string>()

  function stepMarkAreaData(): Array<[Record<string, unknown>, Record<string, unknown>]> {
    const items: Array<[Record<string, unknown>, Record<string, unknown>]> = []
    for (const step of input.steps) {
      const failed = step.status === 'failed' || step.status === 'error'
      const selected = Boolean(input.selectedStepId && step.step_id === input.selectedStepId)
      // 紫色背景带画节点完整窗口 [前置等待开始, 后置等待结束]（无前后置时为执行区间）
      const win = stepFullWindowMs(step)
      if (!win) continue
      const { startMs: start, endMs: end } = win
      items.push([
        {
          xAxis: start,
          itemStyle: {
            color: failed ? palette.failSoft : palette.accentSoft,
            ...(selected
              ? { borderColor: failed ? palette.fail : palette.accent, borderWidth: 1.5 }
              : {}),
          },
        },
        { xAxis: end },
      ])
    }
    return items
  }

  let visibleAxisCount = 0
  function addYAxis(
    name: string,
    options: { hidden?: boolean; showSplitLine?: boolean; formatLabel?: (value: number) => string } = {},
  ): number {
    const index = yAxes.length
    const hidden = options.hidden ?? false
    const side = visibleAxisCount % 2 === 0 ? 'left' : 'right'
    const offset = Math.floor(visibleAxisCount / 2) * 56
    yAxes.push({
      type: 'value',
      gridIndex: 0,
      name,
      position: hidden ? 'right' : side,
      offset: hidden ? 0 : offset,
      show: !hidden,
      nameGap: 8,
      nameTextStyle: { color: palette.muted, fontSize: 11 },
      axisLabel: {
        color: palette.muted,
        fontSize: 11,
        ...(options.formatLabel ? { formatter: options.formatLabel } : {}),
      },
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
    fpsAxisIndex = addYAxis(unit || 'fps', { showSplitLine: true })
  }

  const trackAxisIndex: Record<string, number> = {}
  for (const key of trackKeys) {
    const unit = input.tracks[key]?.unit
    // 内存 pss_kb 数值常在几十万，轴名标 MB、刻度换算成 MB 避免 800,000 这类长数字与名称挤在一起。
    const isKb = unit === 'kb'
    trackAxisIndex[key] = addYAxis(`${TRACK_META[key].label}${isKb ? ' (MB)' : unit ? ` (${unit})` : ''}`, {
      showSplitLine: visibleAxisCount === 0,
      ...(isKb ? { formatLabel: (value: number) => String(Math.round(value / 1024)) } : {}),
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
  // 泳道专用 y 轴（隐藏刻度与轴名，仅用于 custom series 坐标换算，避免左下角与主图刻度重叠）。
  const laneAxisIndex = yAxes.length
  yAxes.push({
    type: 'value',
    gridIndex: 1,
    name: '',
    min: 0,
    max: laneLayout.laneCount,
    show: false,
    splitLine: { show: false },
  })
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
    name: '步骤泳道',
    type: 'custom',
    xAxisIndex: 1,
    yAxisIndex: laneAxisIndex,
    clip: false,
    z: 8,
    cursor: 'pointer',
    encode: { x: 0, y: 1 },
    renderItem: (
      params: { dataIndex?: number },
      api: { coord: (v: number[]) => number[]; size: (v: number[]) => number[] },
    ) => {
      const item: StepLaneItem | undefined = laneLayout.items[Number(params.dataIndex ?? -1)]
      if (!item) return { type: 'group', children: [] }
      // 整条固定 8px 高，严格铺满完整窗口 [前置等待开始, 后置等待结束]（与上方紫色色带左右边缘对齐）。
      const height = 8
      const statusColor = stepStatusColor(palette, item.step.status)
      const children: Array<Record<string, unknown>> = []
      for (const seg of item.segments) {
        const x1 = Number(api.coord([seg.startMs, item.lane])[0])
        const x2 = Number(api.coord([seg.endMs, item.lane])[0])
        const centerY = Number(api.coord([seg.startMs, item.lane + 0.5])[1])
        // 前置浅灰、后置中灰，与执行实色拉开层次；每段右侧留 1px 缝防止相邻段连成一片。
        const rawWidth = Math.abs(x2 - x1)
        const minWidth = seg.kind === 'exec' ? 2 : 1
        const width = rawWidth > minWidth ? rawWidth - 1 : minWidth
        const style: Record<string, unknown> =
          seg.kind === 'before'
            ? { fill: palette.muted, opacity: 0.2 }
            : seg.kind === 'after'
              ? { fill: palette.muted, opacity: 0.5 }
              : { fill: statusColor, opacity: 0.95 }
        children.push({
          type: 'rect',
          shape: { x: Math.min(x1, x2), y: centerY - height / 2, width, height, r: 2 },
          style,
        })
      }
      const selected = Boolean(input.selectedStepId && input.selectedStepId === item.step.step_id)
      if (selected) {
        const x1 = Number(api.coord([item.leftMs, item.lane])[0])
        const x2 = Number(api.coord([item.rightMs, item.lane])[0])
        const centerY = Number(api.coord([item.leftMs, item.lane + 0.5])[1])
        children.push({
          type: 'rect',
          shape: {
            x: Math.min(x1, x2) - 1.5,
            y: centerY - height / 2 - 1.5,
            width: Math.max(3, Math.abs(x2 - x1)) + 3,
            height: height + 3,
            r: 3,
          },
          style: { fill: 'transparent', stroke: palette.ink, lineWidth: 1.5 },
        })
      }
      return { type: 'group', children }
    },
    data: laneLayout.items.map((item) => ({
      value: [item.leftMs, item.lane],
      step: item.step,
    })),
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

  // 当前右侧详情证据窗口高亮框：只作位置参照，不缩放主图、不参与 tooltip。
  const selStart = isoToMs(input.selectionRange?.start ?? null)
  const selEnd = isoToMs(input.selectionRange?.end ?? null)
  if (selStart !== null && selEnd !== null && selEnd > selStart) {
    series.push({
      name: '证据选区',
      type: 'line',
      xAxisIndex: 0,
      yAxisIndex: primaryAxisIndex,
      data: [],
      silent: true,
      markArea: {
        silent: true,
        itemStyle: { color: palette.accentSoft, borderColor: palette.accent, borderWidth: 1, borderType: 'dashed' },
        label: { show: false },
        data: [[{ xAxis: selStart }, { xAxis: selEnd }]],
      },
      z: 2,
    })
  }

  // 同侧多个 y 轴需要额外边距，避免轴名/刻度被裁掉。
  const axesPerSide = Math.max(1, Math.ceil(Math.max(1, visibleAxisCount) / 2))
  const axisMargin = 76 + (axesPerSide - 1) * 60
  grids[0].left = axisMargin
  grids[0].right = axisMargin
  grids[1].left = axisMargin
  grids[1].right = axisMargin

  return {
    animation: false,
    backgroundColor: 'transparent',
    textStyle: { color: palette.ink, fontFamily: 'var(--font)' },
    grid: grids,
    xAxis: xAxes,
    yAxis: yAxes,
    dataZoom: [
      {
        type: 'inside',
        xAxisIndex: [0, 1],
        filterMode: 'none',
        zoomOnMouseWheel: 'shift',
        moveOnMouseMove: true,
        start: input.zoomPercent?.start ?? 0,
        end: input.zoomPercent?.end ?? 100,
      },
      {
        type: 'slider',
        xAxisIndex: [0, 1],
        filterMode: 'none',
        start: input.zoomPercent?.start ?? 0,
        end: input.zoomPercent?.end ?? 100,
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
          if (!name || name === '标注' || name === '证据选区') continue
          const marker = typeof param.marker === 'string' ? param.marker : ''
          if (name === '步骤泳道' || name === '节点') {
            const step = (param.data as { step?: TimelineStep } | undefined)?.step
            if (!step) continue
            if (execWindowMs(step) && step.timing) {
              const win = stepFullWindowMs(step)
              const winSpan = win ? win.endMs - win.startMs : step.duration_ms
              rows.push(
                `${marker}<b>${escapeHtml(step.name)}</b> · ${stepStatusLabel(step.status)} · 完整窗口 ${tooltipDuration(winSpan)}`,
                `${marker}<span style="opacity:0.75">前置等待 ${tooltipDuration(step.timing.before_wait_ms)} + 执行 ${tooltipDuration(step.timing.exec_ms)} + 后置停顿 ${tooltipDuration(step.timing.after_wait_ms)}</span>`,
              )
            } else {
              rows.push(
                `${marker}<b>${escapeHtml(step.name)}</b> · ${stepStatusLabel(step.status)} · ${tooltipDuration(step.duration_ms)}`,
              )
            }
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
