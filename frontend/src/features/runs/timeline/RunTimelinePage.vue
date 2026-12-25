<script setup lang="ts">
import { ArrowLeft, Download, Refresh } from '@element-plus/icons-vue'
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { describeApiError } from '@/api/client'
import { downloadReport, useGenerateReport, useReports } from '@/api/reports'
import { useRunTimeline, type TimelineQueryParams } from '@/api/timeline'
import { useRun } from '@/api/runs'
import { formatDateTime, isTerminalRunStatus, runStatusMeta } from '@/lib/format'
import HelpTip from '@/components/HelpTip.vue'
import Notice from '@/components/Notice.vue'
import PageHead from '@/components/PageHead.vue'
import StatusTag from '@/components/StatusTag.vue'

import TimelineChart from './TimelineChart.vue'
import TimelineLayerStatus from './TimelineLayerStatus.vue'
import TimelineSelectionDetail from './TimelineSelectionDetail.vue'
import TimelineStepList from './TimelineStepList.vue'
import {
  GAP_REASON_LABEL,
  LAYER_STATE_LABEL,
  TIMELINE_LAYERS_PARAM,
  type RunTimeline,
  type TimelineStep,
} from './types'
import { buildBoundaries, findBucket, isoToMs } from './lib/buckets'
import { makeSelection, selectionForStep, selectionFromCustom, type TimeSelection } from './lib/selection'
import { buildSummaryCards } from './lib/summary'
import './timeline.css'

const route = useRoute()
const router = useRouter()
const runId = computed(() => Number(route.params.id))
const validId = computed(() => Number.isFinite(runId.value) && runId.value > 0)

const runQuery = useRun(computed(() => (validId.value ? runId.value : undefined)))
/** 详情证据窗口（点击步骤/桶/框选决定），与主图缩放 zoom 解耦。 */
const selection = ref<TimeSelection | null>(null)
const selectedStep = ref<TimelineStep | null>(null)
/** 主图 dataZoom 缩放视野：只影响曲线、泳道、节点列表与 KPI，不被点击节点缩没。 */
const zoom = ref<{ start: string; end: string } | null>(null)
const chartRef = ref<InstanceType<typeof TimelineChart> | null>(null)
const visibleMetrics = ref({ app_fps: true, mirror_fps: false })
/** 设备指标曲线标签开关：默认只显示应用渲染帧率与内存，镜像帧率/电池/存储/卡顿率默认关闭。 */
const visibleTracks = ref<Record<string, boolean>>({
  memory: true,
  battery: false,
  storage: false,
  janky: false,
})
const TRACK_TAGS = [
  { key: 'memory', label: '内存' },
  { key: 'battery', label: '电量' },
  { key: 'storage', label: '存储' },
  { key: 'janky', label: '卡顿率' },
] as const

function toggleMetric(key: 'app_fps' | 'mirror_fps'): void {
  if (!metricAvailable.value[key]) return
  visibleMetrics.value = { ...visibleMetrics.value, [key]: !visibleMetrics.value[key] }
}

function toggleTrack(key: string): void {
  if (!trackAvailable.value[key]) return
  visibleTracks.value = { ...visibleTracks.value, [key]: !visibleTracks.value[key] }
}

// ---- 指标可用性 / 空状态提示 ----
const metricAvailable = computed(() => ({
  app_fps: (data.value?.series.app_fps?.points?.length ?? 0) > 0,
  mirror_fps: (data.value?.series.mirror_fps?.points?.length ?? 0) > 0,
}))
const trackAvailable = computed<Record<string, boolean>>(() => {
  const tracks = data.value?.tracks ?? {}
  return {
    memory: (tracks.memory?.points?.length ?? 0) > 0,
    battery: (tracks.battery?.points?.length ?? 0) > 0,
    storage: (tracks.storage?.points?.length ?? 0) > 0,
    janky: (tracks.janky?.points?.length ?? 0) > 0,
  }
})

function metricUnavailableText(key: 'app_fps' | 'mirror_fps'): string {
  const layer = data.value?.layers[key]
  if (layer && layer.state !== 'available') return LAYER_STATE_LABEL[layer.state]
  return '本次运行无采样数据'
}

const visibleCurveCount = computed(() => {
  if (!data.value) return 0
  let count = 0
  if (visibleMetrics.value.app_fps && metricAvailable.value.app_fps) count += 1
  if (visibleMetrics.value.mirror_fps && metricAvailable.value.mirror_fps) count += 1
  for (const tag of TRACK_TAGS) {
    if (visibleTracks.value[tag.key] && trackAvailable.value[tag.key]) count += 1
  }
  return count
})

const curveNotice = computed(() => {
  if (!data.value) return ''
  const missing: string[] = []
  if (!metricAvailable.value.app_fps) missing.push(`应用渲染帧率（${metricUnavailableText('app_fps')}）`)
  if (!metricAvailable.value.mirror_fps) missing.push(`镜像输出帧率（${metricUnavailableText('mirror_fps')}）`)
  for (const tag of TRACK_TAGS) {
    if (!trackAvailable.value[tag.key] && visibleTracks.value[tag.key]) {
      missing.push(`${tag.label}（本次运行无采样）`)
    }
  }
  if (visibleCurveCount.value === 0) {
    return `当前没有可显示的曲线：${missing.join('、') || '所选指标本次运行没有采样数据'}。`
  }
  if (!metricAvailable.value.app_fps) {
    return `应用渲染帧率不可用：${metricUnavailableText('app_fps')}。可在设置中调整采样间隔或确认系统可读取 SurfaceFlinger 帧统计。`
  }
  return ''
})

// 只有部分采样有效、曲线中间断开时才列缺口；整段无有效点已由 curveNotice 说明原因，不再刷「断点」误导。
const partialGaps = computed(() => {
  const out: Array<{ key: string; label: string }> = []
  if (!data.value) return out
  const groups: Array<{
    label: string
    series?: { points: unknown[]; gaps: Array<{ start: string; end: string; reason: string }> }
  }> = [
    { label: '应用帧率', series: data.value.series.app_fps },
    { label: '镜像帧率', series: data.value.series.mirror_fps },
  ]
  for (const group of groups) {
    const s = group.series
    if (!s || s.points.length === 0) continue
    for (const [index, gap] of s.gaps.entries()) {
      const reason = GAP_REASON_LABEL[gap.reason] ?? gap.reason
      out.push({
        key: `${group.label}-${index}-${gap.start}`,
        label: `${group.label} · ${reason} · ${formatDateTime(gap.start)} → ${formatDateTime(gap.end)}`,
      })
    }
  }
  return out
})

// ---- 运行摘要（先给结论，再看曲线） ----
const summaryCards = computed(() =>
  buildSummaryCards(data.value, runQuery.data.value ?? null),
)

const networkHost = ref('')
const networkResult = ref('')
const networkCursor = ref<string | null>(null)
const logcatQ = ref('')
const logcatCursor = ref<string | null>(null)

// 主图查询：只随 dataZoom 缩放变化，详情选窗不影响曲线与步骤列表；不拉取详情分页数据。
const chartParams = computed<TimelineQueryParams>(() => ({
  from: zoom.value?.start,
  to: zoom.value?.end,
  layers: TIMELINE_LAYERS_PARAM,
  buckets: zoom.value ? 800 : undefined,
  logcat_limit: 1,
  network_limit: 1,
}))

const timelineQuery = useRunTimeline(
  computed(() => (validId.value ? runId.value : undefined)),
  chartParams,
)
const data = computed<RunTimeline | null>(() => timelineQuery.data.value ?? null)

// 详情证据查询：独立按选中窗口请求，layers 只开 device_state 避免重复计算与传输曲线序列。
const detailParams = computed<TimelineQueryParams>(() => ({
  from: selection.value?.start ?? zoom.value?.start,
  to: selection.value?.end ?? zoom.value?.end,
  kind: selection.value ? selection.value.kind : zoom.value ? 'custom' : undefined,
  layers: 'device_state',
  logcat_limit: 200,
  logcat_cursor: logcatCursor.value,
  logcat_q: logcatQ.value || undefined,
  network_limit: 200,
  network_cursor: networkCursor.value,
  network_host: networkHost.value || undefined,
  network_result: networkResult.value || undefined,
}))
const detailQuery = useRunTimeline(
  computed(() => (validId.value ? runId.value : undefined)),
  detailParams,
)
const detailData = computed<RunTimeline | null>(() => detailQuery.data.value ?? null)
const visibleDetailData = computed<RunTimeline | null>(() => detailData.value ?? data.value)

const statusMeta = computed(() =>
  runStatusMeta(runQuery.data.value?.status ?? data.value?.run.status ?? ''),
)

// 运行报告下载：已有最新导出直接下载，尚未生成则先生成再下载。
const reportsQuery = useReports(computed(() => (validId.value ? runId.value : undefined)))
const latestReport = computed(() => reportsQuery.data.value?.[0] ?? null)
const generateReport = useGenerateReport()
const downloadingReport = ref(false)
const canDownloadReport = computed(() =>
  isTerminalRunStatus(runQuery.data.value?.status ?? data.value?.run.status ?? ''),
)

async function downloadRunReport(): Promise<void> {
  if (!validId.value || !canDownloadReport.value || downloadingReport.value) return
  downloadingReport.value = true
  try {
    let report = latestReport.value
    if (!report) report = await generateReport.mutateAsync({ run_id: runId.value, force: false })
    downloadReport(report.id, `autotest-report-${runId.value}.zip`)
  } catch {
    // 全局错误提示
  } finally {
    downloadingReport.value = false
  }
}

function refreshAll(): void {
  void timelineQuery.refetch()
  void detailQuery.refetch()
}

const runRange = computed(() => ({
  startMs: isoToMs(data.value?.run.range.start) ?? 0,
  endMs: isoToMs(data.value?.run.range.end) ?? 0,
}))
/** 页头只展示运行起止时间。 */
const runRangeText = computed(() => {
  const start = data.value?.run.range.start ?? runQuery.data.value?.started_at
  const end = data.value?.run.range.end ?? runQuery.data.value?.ended_at
  if (!start || !end) return '—'
  return `${formatDateTime(start)} - ${formatDateTime(end)}`
})

/** 右侧详情当前展示的节点：优先取主图最新数据里的同 ID 节点，缩放移出主图视野时仍保留选中对象。 */
const visibleSelectedStep = computed(() => {
  if (!selectedStep.value) return null
  return (
    data.value?.steps.find((step) => step.step_result_id === selectedStep.value?.step_result_id) ??
    selectedStep.value
  )
})

const selectionOverlayRange = computed(() =>
  selection.value ? { start: selection.value.start, end: selection.value.end } : null,
)

function resetCursors(): void {
  networkCursor.value = null
  logcatCursor.value = null
}

function resetWindow(): void {
  selection.value = null
  selectedStep.value = null
  zoom.value = null
  resetCursors()
  chartRef.value?.resetZoom()
}

function clearZoom(): void {
  zoom.value = null
  resetCursors()
  chartRef.value?.resetZoom()
}

function onPickAt(atMs: number): void {
  if (!data.value) return
  const { startMs, endMs } = runRange.value
  const samples = [
    ...(data.value.series.app_fps?.points ?? []),
    ...(data.value.series.mirror_fps?.points ?? []),
  ].map((point) => isoToMs(point.ts))
  const bucket = findBucket(buildBoundaries(samples, startMs, endMs), atMs)
  if (!bucket) return
  selection.value = makeSelection(bucket.start, bucket.end, startMs, endMs, 'bucket')
  selectedStep.value = null
  resetCursors()
}

function onSelectRange(payload: { startMs: number; endMs: number }): void {
  const { startMs, endMs } = runRange.value
  selection.value = selectionFromCustom(payload.startMs, payload.endMs, startMs, endMs)
  selectedStep.value = null
  resetCursors()
}

function onZoomRange(payload: { from: string; to: string } | null): void {
  zoom.value = payload ? { start: payload.from, end: payload.to } : null
  resetCursors()
}

function onSelectStep(step: TimelineStep): void {
  // 选中节点只切右侧详情证据窗口到该节点起止，不改变主图缩放，节点列表和曲线保持完整。
  selectedStep.value = step
  selection.value = selectionForStep(step, runRange.value.startMs, runRange.value.endMs)
  resetCursors()
}

function onNetworkFilter(payload: { host?: string; result?: string; cursor?: string | null }): void {
  networkHost.value = payload.host ?? ''
  networkResult.value = payload.result ?? ''
  networkCursor.value = payload.cursor ?? null
}

function onLogcatFilter(payload: { q?: string; cursor?: string | null }): void {
  logcatQ.value = payload.q ?? ''
  logcatCursor.value = payload.cursor ?? null
}
</script>

<template>
  <div v-if="!validId" class="page">
    <el-result icon="warning" title="无效的运行 ID">
      <template #extra><el-button type="primary" @click="router.push('/scripts?tab=runs')">返回运行记录</el-button></template>
    </el-result>
  </div>

  <div v-else class="page">
    <PageHead :title="`运行 #${runId} · 运行报告`" @back="router.push(`/runs/${runId}`)">
      <template #back><el-icon><ArrowLeft /></el-icon></template>
      <template #title-extra><StatusTag :tone="statusMeta.tone">{{ statusMeta.label }}</StatusTag></template>
      <template #below-title>
        <div class="run-meta">
          <span>{{ runRangeText }}</span>
        </div>
      </template>
      <template #actions>
        <el-button
          :icon="Download"
          :loading="downloadingReport"
          :disabled="!canDownloadReport"
          @click="downloadRunReport"
        >
          下载报告
        </el-button>
        <el-button @click="resetWindow">回到全段</el-button>
        <el-button :icon="Refresh" :loading="timelineQuery.isFetching.value" @click="refreshAll">刷新</el-button>
      </template>
    </PageHead>

    <Notice
      v-if="runQuery.data.value && !isTerminalRunStatus(runQuery.data.value.status)"
      severity="warning"
      title="运行尚未结束"
    >
      运行报告针对已结束的运行；运行中的帧率与进度请查看
      <button type="button" class="cell-link" @click="router.push(`/runs/${runId}`)">运行详情</button>。
    </Notice>

    <div v-else-if="timelineQuery.isError.value" class="card">
      <div class="card-body">
        <el-result icon="warning" title="运行报告加载失败" :sub-title="describeApiError(timelineQuery.error.value)">
          <template #extra>
            <el-button @click="timelineQuery.refetch()">重试</el-button>
            <el-button type="primary" @click="router.push(`/runs/${runId}`)">返回运行详情</el-button>
          </template>
        </el-result>
      </div>
    </div>

    <div v-else-if="timelineQuery.isLoading.value" class="card">
      <div class="card-body"><el-skeleton :rows="8" animated /></div>
    </div>

    <template v-else-if="data">
      <div class="tl-summary" role="list" aria-label="运行摘要">
        <div v-for="card in summaryCards" :key="card.key" class="tl-kpi" role="listitem">
          <span class="tl-kpi-label">
            <i v-if="card.swatch" class="tl-swatch tl-kpi-swatch" :class="card.swatch" />
            {{ card.label }}
          </span>
          <strong class="tl-kpi-value">{{ card.value }}</strong>
          <span class="tl-kpi-hint">{{ card.hint }}</span>
        </div>
      </div>

      <TimelineLayerStatus :data="data" />

      <section class="card tl-chart-card">
        <div class="card-head tl-chart-head">
          <div class="tl-card-title">
            <h2>运行指标与节点</h2>
            <HelpTip
              text="交互说明：点击步骤泳道或下方节点列表 → 右侧显示该节点时间窗内发生的事；点击曲线或空白 → 显示所在采样桶；直接拖拽框选 → 右侧显示框选窗口内的证据（均不缩小主图曲线）。缩放主图请用右上角缩放工具或 Shift+滚轮。"
            />
          </div>
          <div class="tl-chart-head-side">
            <span v-if="zoom" class="tl-zoom-chip">
              曲线已缩放：<strong class="code-text">{{ formatDateTime(zoom.start) }} ~ {{ formatDateTime(zoom.end) }}</strong>
              <button type="button" class="tl-link-btn" @click="clearZoom">恢复全图</button>
            </span>
            <span class="hint">色带与泳道 = 完整窗口：<i class="tl-seg-key before" />前置等待 <i class="tl-seg-key exec" />执行 <i class="tl-seg-key after" />后置停顿 · 状态 <i class="tl-dot pass" /> 通过 <i class="tl-dot skipped" /> 跳过 <i class="tl-dot failed" /> 失败</span>
          </div>
        </div>
        <div class="card-body">
          <div class="tl-metric-bar" role="group" aria-label="曲线指标开关">
            <div class="tl-metric-group">
              <button
                type="button"
                class="tl-tag"
                :class="{ active: visibleMetrics.app_fps && metricAvailable.app_fps, disabled: !metricAvailable.app_fps }"
                :disabled="!metricAvailable.app_fps"
                :aria-pressed="visibleMetrics.app_fps && metricAvailable.app_fps"
                :title="metricAvailable.app_fps ? '显示/隐藏应用渲染帧率' : metricUnavailableText('app_fps')"
                @click="toggleMetric('app_fps')"
              >
                <span class="tl-swatch app" />应用渲染帧率
              </button>
              <button
                type="button"
                class="tl-tag"
                :class="{ active: visibleMetrics.mirror_fps && metricAvailable.mirror_fps, disabled: !metricAvailable.mirror_fps }"
                :disabled="!metricAvailable.mirror_fps"
                :aria-pressed="visibleMetrics.mirror_fps && metricAvailable.mirror_fps"
                :title="metricAvailable.mirror_fps ? '显示/隐藏镜像输出帧率' : metricUnavailableText('mirror_fps')"
                @click="toggleMetric('mirror_fps')"
              >
                <span class="tl-swatch mirror" />镜像输出帧率
              </button>
            </div>
            <span class="tl-metric-divider" aria-hidden="true" />
            <div class="tl-metric-group">
              <button
                v-for="tag in TRACK_TAGS"
                :key="tag.key"
                type="button"
                class="tl-tag"
                :class="{ active: visibleTracks[tag.key] && trackAvailable[tag.key], disabled: !trackAvailable[tag.key] }"
                :disabled="!trackAvailable[tag.key]"
                :aria-pressed="visibleTracks[tag.key] && trackAvailable[tag.key]"
                :title="trackAvailable[tag.key] ? `显示/隐藏${tag.label}` : `${tag.label}：本次运行无采样数据`"
                @click="toggleTrack(tag.key)"
              >
                <span class="tl-swatch" :class="`track-${tag.key}`" />{{ tag.label }}
              </button>
            </div>
          </div>

          <Notice
            v-if="curveNotice"
            severity="warning"
            variant="compact"
            class="tl-curve-notice"
            :title="curveNotice"
          />
          <div v-if="partialGaps.length" class="tl-gaps">
            曲线缺口：
            <span v-for="gap in partialGaps" :key="gap.key" class="tl-gap-chip">
              {{ gap.label }}
            </span>
          </div>
          <TimelineChart
            ref="chartRef"
            :data="data"
            :visible-metrics="visibleMetrics"
            :visible-tracks="visibleTracks"
            :selected-step-id="selectedStep?.step_id ?? null"
            :selection-range="selectionOverlayRange"
            @pick-at="onPickAt"
            @select-node="onSelectStep"
            @select-range="onSelectRange"
            @zoom-range="onZoomRange"
          />
          <p class="tl-foot-hint hint">曲线独立采样、缺口不插值；虚线框标出右侧详情对应的证据窗口。</p>
        </div>
      </section>

      <div class="tl-bottom">
        <section class="card tl-steps-card">
          <div class="card-head">
            <h2>步骤与节点</h2>
            <span class="hint">{{ data.steps.length }} 个</span>
          </div>
          <div class="card-body tl-steps-body">
            <TimelineStepList
              :data="data"
              :active-step-id="selectedStep?.step_id ?? selection?.step_id ?? null"
              @select-step="onSelectStep"
            />
          </div>
        </section>

        <TimelineSelectionDetail
          v-if="visibleDetailData"
          :data="visibleDetailData"
          :selected-step="visibleSelectedStep"
          :can-clear="selection !== null || selectedStep !== null || zoom !== null"
          :refreshing="detailQuery.isFetching.value && detailData !== null"
          :network-host="networkHost"
          :network-result="networkResult"
          :logcat-q="logcatQ"
          @network-filter="onNetworkFilter"
          @logcat-filter="onLogcatFilter"
          @clear-selection="resetWindow"
        />
      </div>
    </template>
  </div>
</template>
