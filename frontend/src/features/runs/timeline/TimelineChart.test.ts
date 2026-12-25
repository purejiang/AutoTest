import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import type { RunTimeline } from './types'

const handlers = new Map<string, (params: unknown) => void>()
const dispatchAction = vi.fn()
let lastOption: Record<string, unknown> | null = null

vi.mock('echarts/core', () => ({
  use: vi.fn(),
  init: () => ({
    setOption: (option: Record<string, unknown>) => { lastOption = option },
    on: (name: string, fn: (params: unknown) => void) => handlers.set(name, fn),
    getZr: () => ({ on: vi.fn() }),
    getOption: () => ({ dataZoom: [{ start: 0, end: 100 }] }),
    dispatchAction,
    convertFromPixel: () => [Date.parse('2026-12-24T00:00:10.000Z'), 40],
    dispose: vi.fn(),
  }),
}))
vi.mock('echarts/charts', () => ({ LineChart: {}, BarChart: {}, ScatterChart: {} }))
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
})
