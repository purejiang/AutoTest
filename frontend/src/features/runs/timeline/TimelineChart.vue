<script setup lang="ts">
import * as echarts from 'echarts/core'
import { BarChart, LineChart, ScatterChart } from 'echarts/charts'
import {
  BrushComponent,
  DataZoomComponent,
  GridComponent,
  MarkAreaComponent,
  MarkPointComponent,
  ToolboxComponent,
  TooltipComponent,
} from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import type { RunTimeline, TimelineStep } from './types'
import { buildChartOption, chartHeight, TRACK_META, type ChartPalette } from './lib/chartOption'
import { isoToMs } from './lib/buckets'

echarts.use([
  LineChart,
  BarChart,
  ScatterChart,
  GridComponent,
  TooltipComponent,
  DataZoomComponent,
  BrushComponent,
  ToolboxComponent,
  MarkAreaComponent,
  MarkPointComponent,
  CanvasRenderer,
])

const props = defineProps<{
  data: RunTimeline | null
  visibleMetrics: { app_fps: boolean; mirror_fps: boolean }
  visibleTracks?: Record<string, boolean>
  selectedStepId?: string | null
}>()

const emit = defineEmits<{
  (e: 'pick-at', atMs: number): void
  (e: 'select-node', step: TimelineStep): void
  (e: 'select-range', payload: { startMs: number; endMs: number }): void
  (e: 'zoom-range', payload: { from: string; to: string } | null): void
}>()

const host = ref<HTMLElement | null>(null)
let chart: echarts.ECharts | null = null
let zoomTimer: ReturnType<typeof setTimeout> | null = null
let resizeObserver: ResizeObserver | null = null
let suppressZoomEmit = false

function readPalette(): ChartPalette {
  const style = typeof document !== 'undefined' ? getComputedStyle(document.documentElement) : null
  const token = (name: string): string => style?.getPropertyValue(name).trim() || ''
  return {
    accent: token('--accent'),
    info: token('--info'),
    pass: token('--pass'),
    warn: token('--warn'),
    fail: token('--fail'),
    ink: token('--ink'),
    muted: token('--muted'),
    line: token('--line'),
    lineSoft: token('--line-soft'),
    panel: token('--panel'),
    accentSoft: token('--accent-soft'),
    failSoft: token('--fail-soft'),
  }
}

const trackKeys = computed(() =>
  Object.keys(props.data?.tracks ?? {}).filter(
    (key) =>
      TRACK_META[key] &&
      (props.data?.tracks[key]?.points?.length ?? 0) > 0 &&
      (props.visibleTracks?.[key] ?? true),
  ),
)
const height = computed(() => chartHeight(trackKeys.value))
const option = computed(() =>
  props.data
    ? buildChartOption(
        {
          series: props.data.series,
          visibleMetrics: props.visibleMetrics,
          visibleTracks: props.visibleTracks,
          selectedStepId: props.selectedStepId ?? null,
          tracks: props.data.tracks,
          steps: props.data.steps,
          nodes: props.data.nodes,
        },
        readPalette(),
      )
    : null,
)

function applyOption(): void {
  if (!chart || !option.value) return
  suppressZoomEmit = true
  chart.setOption(option.value, { notMerge: true, lazyUpdate: false })
  suppressZoomEmit = false
}

function emitZoomFromOption(): void {
  if (!chart || !props.data || suppressZoomEmit) return
  const dz = (chart.getOption() as { dataZoom?: Array<{ start?: number; end?: number }> }).dataZoom
  const first = dz?.[0]
  if (!first || typeof first.start !== 'number' || typeof first.end !== 'number') return
  if (first.start <= 0.01 && first.end >= 99.99) {
    emit('zoom-range', null)
    return
  }
  const startMs = isoToMs(props.data.run.range.start)
  const endMs = isoToMs(props.data.run.range.end)
  if (startMs === null || endMs === null) return
  const span = endMs - startMs
  emit('zoom-range', {
    from: new Date(startMs + (span * first.start) / 100).toISOString(),
    to: new Date(startMs + (span * first.end) / 100).toISOString(),
  })
}

function bindEvents(): void {
  if (!chart) return
  chart.on('click', (params) => {
    const hit = params as { seriesName?: string; data?: { step?: TimelineStep } }
    if (hit.seriesName === '节点' && hit.data?.step) {
      emit('select-node', hit.data.step)
      return
    }
    const value = (params as { value?: unknown }).value
    if (Array.isArray(value) && typeof value[0] === 'number') emit('pick-at', value[0])
  })
  chart.getZr().on('click', (event) => {
    if (event.target || !chart) return
    const pixel = chart.convertFromPixel({ xAxisIndex: 0 }, [event.offsetX, event.offsetY])
    const at = Array.isArray(pixel) ? pixel[0] : null
    if (typeof at === 'number' && Number.isFinite(at)) emit('pick-at', at)
  })
  chart.on('brushEnd', (params) => {
    const areas = (params as { areas?: Array<{ coordRange?: number[] }> }).areas
    const range = areas?.[0]?.coordRange
    if (Array.isArray(range) && range.length >= 2 && typeof range[0] === 'number' && typeof range[1] === 'number') {
      emit('select-range', { startMs: Math.min(range[0], range[1]), endMs: Math.max(range[0], range[1]) })
    }
  })
  chart.on('dataZoom', () => {
    if (zoomTimer) clearTimeout(zoomTimer)
    zoomTimer = setTimeout(emitZoomFromOption, 220)
  })
}

onMounted(() => {
  if (!host.value) return
  chart = echarts.init(host.value, undefined, { renderer: 'canvas' })
  applyOption()
  bindEvents()
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => chart?.resize())
    resizeObserver.observe(host.value)
  }
})

watch(option, () => applyOption())

onBeforeUnmount(() => {
  if (zoomTimer) clearTimeout(zoomTimer)
  resizeObserver?.disconnect()
  resizeObserver = null
  chart?.dispose()
  chart = null
})

function resetZoom(): void {
  chart?.dispatchAction({ type: 'dataZoom', start: 0, end: 100 })
  emit('zoom-range', null)
}

defineExpose({ resetZoom })
</script>

<template>
  <div ref="host" class="timeline-chart" :style="{ height: `${height}px` }" />
</template>

<style scoped>
.timeline-chart {
  width: 100%;
  min-height: 260px;
}
</style>
