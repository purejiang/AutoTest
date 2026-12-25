import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import type { RunTimeline } from './types'

const handlers = new Map<string, (params: unknown) => void>()
const dispatchAction = vi.fn()
let lastOption: Record<string, unknown> | null = null
let currentDz = { start: 0, end: 100 }

vi.mock('echarts/core', () => ({
  use: vi.fn(),
  init: () => ({
    setOption: (option: Record<string, unknown>) => { lastOption = option },
    on: (name: string, fn: (params: unknown) => void) => handlers.set(name, fn),
    getZr: () => ({ on: vi.fn() }),
    getOption: () => ({ dataZoom: [currentDz] }),
    dispatchAction,
    convertFromPixel: () => [Date.parse('2026-12-24T00:00:10.000Z'), 40],
    dispose: vi.fn(),
  }),
}))
vi.mock('echarts/charts', () => ({ LineChart: {}, BarChart: {}, ScatterChart: {}, CustomChart: {} }))
vi.mock('echarts/components', () => ({
  BrushComponent: {}, DataZoomComponent: {}, GridComponent: {},
  MarkAreaComponent: {}, MarkPointComponent: {}, ToolboxComponent: {}, TooltipComponent: {},
}))
vi.mock('echarts/renderers', () => ({ CanvasRenderer: {} }))

import TimelineChart from './TimelineChart.vue'

const data: RunTimeline = {
  run: {
    id: 1, status: 'succeeded',
    started_at: '2026-12-24T00:00:00.000Z', ended_at: '2026-12-24T00:00:20.000Z',
    range: { start: '2026-12-24T00:00:00.000Z', end: '2026-12-24T00:00:20.000Z' },
  },
  selection: { start: '2026-12-24T00:00:00.000Z', end: '2026-12-24T00:00:20.000Z', kind: 'full', clipped: false },
  layers: {},
  series: {
    app_fps: {
      metric: 'app_fps', unit: 'fps', downsampled: false,
      points: [
        { ts: '2026-12-24T00:00:00.000Z', value: 60, dims: {} },
        { ts: '2026-12-24T00:00:10.000Z', value: 0, dims: {} },
      ],
      gaps: [],
    },
  },
  tracks: {},
  steps: [
    { step_result_id: 1, step_id: 's1', name: '点击登录', type: 'click', status: 'passed', node_address: '', started_at: '2026-12-24T00:00:00.000Z', ended_at: '2026-12-24T00:00:10.000Z', duration_ms: 10000, error: null },
  ],
  nodes: { failures: [], screenshots: [], network_switches: [], network_density: [] },
  evidence: { device_state: { snapshot: null, changes: [] }, network: { items: [], total: 0, next_cursor: null }, screenshots: [], logcat: { items: [], total: 0, next_cursor: null }, events: [] },
  generated_at: '2026-12-24T00:00:21.000Z',
}

describe('TimelineChart', () => {
  it('disables axis containShape/boundaryGap and keeps zoomPercent across data refreshes', async () => {
    currentDz = { start: 0, end: 100 }
    const wrapper = mount(TimelineChart, {
      props: { data, visibleMetrics: { app_fps: true, mirror_fps: false } },
    })
    const xAxis = lastOption?.xAxis as Array<Record<string, unknown>>
    expect(xAxis).toHaveLength(2)
    for (const ax of xAxis) {
      expect(ax.containShape).toBe(false)
      expect(ax.boundaryGap).toBe(false)
      expect(ax.min).toBe(Date.parse('2026-12-24T00:00:00.000Z'))
      expect(ax.max).toBe(Date.parse('2026-12-24T00:00:20.000Z'))
    }

    // 模拟用户把缩放拖到 10%~30% 后触发 220ms 防抖回调
    currentDz = { start: 10, end: 30 }
    handlers.get('dataZoom')?.({})
    await new Promise((resolve) => setTimeout(resolve, 280))
    const emitted = wrapper.emitted('zoom-range')
    expect(emitted?.at(-1)?.[0]).toEqual({
      from: '2026-12-24T00:00:02.000Z',
      to: '2026-12-24T00:00:06.000Z',
    })

    // 父组件拉新窗口数据回传新 data → option 重建（真实场景 notMerge）后 dataZoom 仍是 10~30
    await wrapper.setProps({ data: { ...data, generated_at: '2026-12-24T00:00:22.000Z' } })
    const dz = lastOption?.dataZoom as Array<{ start?: number; end?: number }>
    expect(dz[0]).toMatchObject({ start: 10, end: 30 })
    expect(dz[1]).toMatchObject({ start: 10, end: 30 })

    ;(wrapper.vm as unknown as { resetZoom: () => void }).resetZoom()
    await wrapper.setProps({ data: { ...data, generated_at: '2026-12-24T00:00:23.000Z' } })
    const dzReset = lastOption?.dataZoom as Array<{ start?: number; end?: number }>
    expect(dzReset[0]).toMatchObject({ start: 0, end: 100 })
    currentDz = { start: 0, end: 100 }
  })

  it('builds ECharts option and emits bucket/zoom/brush selections', async () => {
    const wrapper = mount(TimelineChart, {
      props: { data, visibleMetrics: { app_fps: true, mirror_fps: false } },
    })
    const series = lastOption?.series as Array<{ name?: string; data?: unknown[] }>
    expect(series.some((s) => s.name === '应用渲染帧率')).toBe(true)
    expect(series.some((s) => s.name === '镜像输出帧率')).toBe(false)

    handlers.get('click')?.({ value: [Date.parse('2026-12-24T00:00:10.000Z'), 0] })
    expect(wrapper.emitted('pick-at')?.[0]?.[0]).toBe(Date.parse('2026-12-24T00:00:10.000Z'))

    handlers.get('click')?.({ seriesName: '节点', data: { step: data.steps[0] } })
    expect(wrapper.emitted('select-node')?.[0]?.[0]).toMatchObject({ step_id: 's1', status: 'passed' })

    handlers.get('brushEnd')?.({ areas: [{ coordRange: [Date.parse('2026-12-24T00:00:05.000Z'), Date.parse('2026-12-24T00:00:12.000Z')] }] })
    expect(wrapper.emitted('select-range')?.[0]?.[0]).toEqual({
      startMs: Date.parse('2026-12-24T00:00:05.000Z'),
      endMs: Date.parse('2026-12-24T00:00:12.000Z'),
    })

    ;(wrapper.vm as unknown as { resetZoom: () => void }).resetZoom()
    expect(dispatchAction).toHaveBeenCalledWith({ type: 'dataZoom', start: 0, end: 100 })
    expect(wrapper.emitted('zoom-range')?.[0]?.[0]).toBeNull()
  })

  it('draws purple band and lane bar on the exact same full window [before_start, after_end]', () => {
    const timed: RunTimeline = {
      ...data,
      steps: [
        {
          ...data.steps[0],
          started_at: '2026-12-24T00:00:02.000Z',
          ended_at: '2026-12-24T00:00:06.000Z',
          duration_ms: 2000,
          timing: {
            before_wait_ms: 500,
            exec_ms: 2000,
            after_wait_ms: 2000,
            exec_ended_at: '2026-12-24T00:00:04.000Z',
          },
        },
      ],
    }
    const wrapper = mount(TimelineChart, {
      props: { data: timed, visibleMetrics: { app_fps: true, mirror_fps: false } },
    })
    const option = lastOption as Record<string, unknown>
    const series = option.series as Array<Record<string, unknown>>
    // 紫色背景带画完整窗口 [started_at - before_wait_ms = 1.5s, ended_at = 6s]
    const markerSeries = series.find((s) => Array.isArray((s.markArea as { data?: unknown[] } | undefined)?.data))
    const markData = (markerSeries?.markArea as { data: Array<Array<{ xAxis?: number }>> }).data
    expect(markData.map((pair) => [pair[0].xAxis, pair[1].xAxis])).toEqual([
      [Date.parse('2026-12-24T00:00:01.500Z'), Date.parse('2026-12-24T00:00:06.000Z')],
    ])
    const lane = series.find((s) => s.name === '步骤泳道') as {
      type: string
      xAxisIndex: number
      renderItem: (
        params: { dataIndex: number },
        api: { coord: (v: number[]) => number[]; size: (v: number[]) => number[] },
      ) => { children: Array<{ shape: { x: number; width: number; height: number }; style: { fill: string; opacity?: number } }> }
      data: Array<{ step: unknown }>
    }
    expect(lane.type).toBe('custom')
    expect(lane.xAxisIndex).toBe(1)
    const rendered = lane.renderItem(
      { dataIndex: 0 },
      { coord: ([x]: number[]) => [x, 0], size: () => [0, 14] },
    )
    // 三段同高 8px 铺满完整窗口：前置浅灰 [1.5s, 2s)、执行状态色 [2s, 4s)、后置中灰 [4s, 6s)，整体与紫色带 [1.5s, 6s] 完全对齐
    expect(rendered.children).toHaveLength(3)
    expect(rendered.children.map((c) => [c.shape.x, c.shape.width])).toEqual([
      [Date.parse('2026-12-24T00:00:01.500Z'), 499],
      [Date.parse('2026-12-24T00:00:02.000Z'), 1999],
      [Date.parse('2026-12-24T00:00:04.000Z'), 1999],
    ])
    expect(rendered.children.every((c) => c.shape.height === 8)).toBe(true)
    const opacities = rendered.children.map((c) => Number(c.style.opacity))
    expect(opacities[0]).toBeLessThan(opacities[2]) // 前置浅、后置深
    expect(opacities[2]).toBeLessThan(opacities[1]) // 后置透明度低于执行实色
    // 点击泳道条形触发 select-node
    handlers.get('click')?.({ seriesName: '步骤泳道', data: { step: timed.steps[0] } })
    expect(wrapper.emitted('select-node')?.at(-1)?.[0]).toMatchObject({ step_id: 's1' })

    // 选中态外框严格等于完整窗口 [1.5s, 6s]，与紫色色带完全重合
    const selectedWrapper = mount(TimelineChart, {
      props: {
        data: timed,
        visibleMetrics: { app_fps: true, mirror_fps: false },
        selectedStepId: timed.steps[0]!.step_id,
      },
    })
    expect(selectedWrapper).toBeTruthy()
    const selSeries = (lastOption as Record<string, unknown>).series as Array<Record<string, unknown>>
    const selLane = selSeries.find((s) => s.name === '步骤泳道') as typeof lane
    const selRendered = selLane.renderItem(
      { dataIndex: 0 },
      { coord: ([x]: number[]) => [x, 0], size: () => [0, 14] },
    )
    const selBox = selRendered.children[selRendered.children.length - 1]!
    expect(selBox.shape.x).toBeCloseTo(Date.parse('2026-12-24T00:00:01.500Z') - 1.5, 5)
    expect(selBox.shape.width).toBeCloseTo(4500 + 3, 5)
  })

  it('draws selectionRange overlay without resizing chart domain and formats memory axis in MB', () => {
    const rich: RunTimeline = {
      ...data,
      tracks: {
        memory: {
          unit: 'kb',
          points: [
            { ts: '2026-12-24T00:00:01.000Z', pss_kb: 512000 },
            { ts: '2026-12-24T00:00:02.000Z', pss_kb: 524288 },
          ],
        },
      },
    }
    mount(TimelineChart, {
      props: {
        data: rich,
        visibleMetrics: { app_fps: true, mirror_fps: false },
        visibleTracks: { memory: true },
        selectionRange: { start: '2026-12-24T00:00:05.000Z', end: '2026-12-24T00:00:08.000Z' },
      },
    })
    const option = lastOption as Record<string, unknown>
    const series = option.series as Array<Record<string, unknown>>
    const overlay = series.find((s) => s.name === '证据选区') as { markArea: { data: Array<Array<{ xAxis: number }>> } }
    expect(overlay).toBeTruthy()
    expect(overlay.markArea.data[0]).toEqual([
      { xAxis: Date.parse('2026-12-24T00:00:05.000Z') },
      { xAxis: Date.parse('2026-12-24T00:00:08.000Z') },
    ])

    const yAxes = option.yAxis as Array<{ name?: string; axisLabel?: { formatter?: (v: number) => string } }>
    const memAxis = yAxes.find((a) => a.name?.includes('内存'))!
    expect(memAxis.name).toContain('MB')
    expect(memAxis.axisLabel?.formatter?.(524288)).toBe('512')
  })
})
