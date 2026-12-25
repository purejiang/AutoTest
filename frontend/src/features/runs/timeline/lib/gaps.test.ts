import { describe, expect, it } from 'vitest'

import { gapReasonLabel, splitByGaps } from './gaps'
import { buildChartOption, stepStatusColor, type ChartPalette } from './chartOption'
import type { TimelinePoint } from '../types'

const PALETTE: ChartPalette = {
  accent: 'var(--accent)', info: 'var(--info)', pass: 'var(--pass)', warn: 'var(--warn)', fail: 'var(--fail)',
  ink: 'var(--ink)', muted: 'var(--muted)', line: 'var(--line)', lineSoft: 'var(--line-soft)',
  panel: 'var(--panel)', accentSoft: 'var(--accent-soft)', failSoft: 'var(--fail-soft)',
}

const T0 = Date.parse('2026-12-24T00:00:00.000Z')
const T = (s: number) => new Date(T0 + s * 1000).toISOString()
const point = (s: number, value: number | null): TimelinePoint => ({ ts: T(s), value, dims: {} })

describe('splitByGaps', () => {
  it('splits on explicit gaps and keeps true zero as a valid value', () => {
    const points = [point(0, 60), point(5, 0), point(10, 58), point(20, 55)]
    const segments = splitByGaps(points, [{ start: T(5), end: T(10), reason: 'app_changed' }])
    expect(segments).toHaveLength(2)
    expect(segments[0].map((p) => p.value)).toEqual([60, 0])
    expect(segments[1].map((p) => p.value)).toEqual([58, 55])
  })

  it('splits on null values and never connects across them', () => {
    const segments = splitByGaps([point(0, 30), point(5, null), point(10, 40)], [])
    expect(segments.map((seg) => seg.map((p) => p.value))).toEqual([[30], [40]])
  })

  it('labels gap reasons', () => {
    expect(gapReasonLabel('app_changed')).toBe('前台应用切换')
    expect(gapReasonLabel('custom_reason')).toBe('custom_reason')
  })
})

describe('buildChartOption', () => {
  it('creates one line series per continuous segment and independent axes for tracks', () => {
    const option = buildChartOption(
      {
        series: {
          app_fps: {
            metric: 'app_fps',
            unit: 'fps',
            downsampled: false,
            points: [point(0, 60), point(5, 0), point(10, 58)],
            gaps: [{ start: T(5), end: T(10), reason: 'gap' }],
          },
        },
        visibleMetrics: { app_fps: true, mirror_fps: true },
        selectedStepId: 's3',
        tracks: {
          memory: { unit: 'kb', points: [{ ts: T(0), pss_kb: 100 }] },
          battery: { unit: '%', points: [{ ts: T(0), level: 88 }] },
        },
        steps: [
          { step_result_id: 1, step_id: 's1', name: '成功', type: 'click', status: 'passed', node_address: '', started_at: T(0), ended_at: T(4), duration_ms: 4000, error: null },
          { step_result_id: 2, step_id: 's2', name: '跳过', type: 'click', status: 'skipped', node_address: '', started_at: T(5), ended_at: T(9), duration_ms: 4000, error: null },
          { step_result_id: 3, step_id: 's3', name: '失败', type: 'click', status: 'failed', node_address: '', started_at: T(10), ended_at: T(14), duration_ms: 4000, error: null },
        ],
        nodes: { failures: [], screenshots: [], network_density: [] },
      },
      PALETTE,
    )
    const series = option.series as Array<Record<string, unknown>>
    const lines = series.filter((s) => s.type === 'line' && s.name === '应用渲染帧率')
    expect(lines).toHaveLength(2)
    expect((lines[0].data as unknown[])[1]).toEqual([T0 + 5000, 0])
    expect((lines[1].data as unknown[])[0]).toEqual([T0 + 10000, 58])
    const yAxes = option.yAxis as Array<{ name: string }>
    expect(yAxes[0].name).toContain('fps')
    expect(yAxes.some((a) => a.name.includes('内存'))).toBe(true)
    expect(yAxes.some((a) => a.name.includes('电量'))).toBe(true)
    expect((option.xAxis as Array<{ axisLabel: { show: boolean } }>).filter((a) => a.axisLabel.show)).toHaveLength(1)

    const laneSeries = series.find((s) => s.name === '步骤泳道') as {
      type: string
      renderItem: (
        params: { dataIndex: number },
        api: { coord: (v: number[]) => number[]; size: (v: number[]) => number[] },
      ) => { children: Array<{ style: { fill?: string; stroke?: string } }> }
      data: Array<{ step: { step_id: string } }>
    }
    expect(laneSeries.type).toBe('custom')
    const api = { coord: ([x]: number[]) => [x, 0], size: () => [0, 20] }
    const laneFills = laneSeries.data.map((_item, index) =>
      laneSeries.renderItem({ dataIndex: index }, api).children[0].style.fill,
    )
    expect(laneFills).toEqual([PALETTE.pass, PALETTE.warn, PALETTE.fail])
    expect(laneSeries.data[2].step.step_id).toBe('s3')
    // 选中步骤（s3）在泳道条最外层画描边高亮框
    const selectedChildren = laneSeries.renderItem({ dataIndex: 2 }, api).children
    expect(selectedChildren[selectedChildren.length - 1].style.stroke).toBe(PALETTE.ink)
    expect(stepStatusColor(PALETTE, 'error')).toBe(PALETTE.fail)

    // 选中的节点对应步骤色块加描边
    const markerHost = lines[0] as {
      markArea?: { data: Array<[Record<string, unknown>, Record<string, unknown>]> }
    }
    const highlighted = markerHost.markArea?.data.filter(
      ([start]) => (start.itemStyle as { borderWidth?: number } | undefined)?.borderWidth === 1.5,
    )
    expect(highlighted).toHaveLength(1)
    expect((highlighted?.[0]?.[0]?.itemStyle as { borderColor?: string } | undefined)?.borderColor).toBe(
      PALETTE.fail,
    )

    // 内存与电量叠加在同一个绘图区（同一 xAxisIndex），各自独立 y 轴
    const memorySeries = series.filter((s) => String(s.name).startsWith('内存'))
    const batterySeries = series.filter((s) => String(s.name).startsWith('电量'))
    expect(memorySeries).toHaveLength(2)
    expect(batterySeries).toHaveLength(1)
    const overlayXAxis = batterySeries[0].xAxisIndex
    expect(memorySeries.every((s) => s.xAxisIndex === overlayXAxis)).toBe(true)
    expect(memorySeries[0].yAxisIndex).not.toBe(batterySeries[0].yAxisIndex)
  })

  it('tooltip 带时间、单位与节点信息', () => {
    const option = buildChartOption(
      {
        series: {},
        visibleMetrics: { app_fps: true, mirror_fps: true },
        tracks: {},
        steps: [],
        nodes: {
          failures: [],
          screenshots: [],
          network_density: [{ start: T(0), count: 2 }],
        },
      },
      PALETTE,
    )
    const tooltip = option.tooltip as { formatter: (raw: unknown) => string }
    const text = tooltip.formatter([
      { axisValue: T0, seriesName: '内存 · PSS', marker: '●', value: [T0, 2048] },
      {
        axisValue: T0,
        seriesName: '节点',
        marker: '●',
        data: {
          step: {
            step_id: 's1',
            name: '点击登录',
            status: 'passed',
            duration_ms: 1200,
          },
        },
      },
    ])
    expect(text).toContain('内存 · PSS')
    expect(text).toContain('2.0 MB')
    expect(text).toContain('点击登录')
    expect(text).toContain('通过')
    expect(text).toContain('1.2 s')
  })

  it('通过 visibleTracks 关闭某个指标后不再生成对应曲线与 y 轴', () => {
    const option = buildChartOption(
      {
        series: {},
        visibleMetrics: { app_fps: true, mirror_fps: true },
        visibleTracks: { memory: true, battery: false },
        tracks: {
          memory: { unit: 'kb', points: [{ ts: T(0), pss_kb: 100 }] },
          battery: { unit: '%', points: [{ ts: T(0), level: 88 }] },
        },
        steps: [],
        nodes: { failures: [], screenshots: [], network_density: [] },
      },
      PALETTE,
    )
    const series = option.series as Array<Record<string, unknown>>
    expect(series.some((s) => String(s.name).startsWith('内存'))).toBe(true)
    expect(series.some((s) => String(s.name).startsWith('电量'))).toBe(false)
    const yAxes = option.yAxis as Array<{ name: string }>
    expect(yAxes.some((a) => a.name.includes('电量'))).toBe(false)
  })
})
