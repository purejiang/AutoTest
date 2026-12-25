<script setup lang="ts">
import { ArrowLeft, Download, Refresh } from '@element-plus/icons-vue'
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { describeApiError } from '@/api/client'
import { downloadReport, useGenerateReport, useReports } from '@/api/reports'
import { useRunTimeline, type TimelineQueryParams } from '@/api/timeline'
import { useRun } from '@/api/runs'
import { formatBytes, formatDateTime, formatDuration, isTerminalRunStatus, runStatusMeta } from '@/lib/format'
import Notice from '@/components/Notice.vue'
import PageHead from '@/components/PageHead.vue'
import StatusTag from '@/components/StatusTag.vue'

import TimelineChart from './TimelineChart.vue'
import TimelineLayerStatus from './TimelineLayerStatus.vue'
import TimelineSelectionDetail from './TimelineSelectionDetail.vue'
import TimelineStepList from './TimelineStepList.vue'
import {
  LAYER_STATE_LABEL,
  TIMELINE_LAYERS_PARAM,
  type RunTimeline,
  type TimelineNode,
  type TimelineStep,
} from './types'
import { buildBoundaries, findBucket, isoToMs } from './lib/buckets'
import { makeSelection, selectionFromCustom, type TimeSelection } from './lib/selection'
import './timeline.css'

const route = useRoute()
const router = useRouter()
const runId = computed(() => Number(route.params.id))
const validId = computed(() => Number.isFinite(runId.value) && runId.value > 0)

const runQuery = useRun(computed(() => (validId.value ? runId.value : undefined)))
const selection = ref<TimeSelection | null>(null)
const selectedStep = ref<TimelineStep | null>(null)
const zoom = ref<{ start: string; end: string } | null>(null)
const chartRef = ref<InstanceType<typeof TimelineChart> | null>(null)
const visibleMetrics = ref({ app_fps: true, mirror_fps: true })
/** 设备指标曲线标签开关：选中的指标叠在同一张图上。 */
const visibleTracks = ref<Record<string, boolean>>({
  memory: true,
  battery: true,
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
    return `应用渲染帧率不可用：${metricUnavailableText('app_fps')}。可在设置中调整采样间隔或确认设备支持 gfxinfo。`
  }
  return ''
})

// ---- 运行摘要（先给结论，再看曲线） ----
const summaryCards = computed(() => {
  const d = data.value
  const run = runQuery.data.value
  if (!d && !run) return []
  const startMs = isoToMs(d?.run.range.start ?? run?.started_at ?? null)
  const endMs = isoToMs(d?.run.range.end ?? run?.ended_at ?? null)
  const durationText =
    startMs !== null && endMs !== null ? formatDuration(Math.max(0, endMs - startMs)) : '—'

  const steps = d?.steps ?? []
  const passed = steps.filter((step) => step.status === 'passed').length
  const failed = steps.filter((step) => step.status === 'failed' || step.status === 'error').length
  const skipped = steps.filter((step) => step.status === 'skipped').length
  const totalSteps = steps.length || run?.total_steps || 0

  const fpsStats = (key: 'app_fps' | 'mirror_fps'): { avg: number; min: number } | null => {
    const values = (d?.series[key]?.points ?? [])
      .map((point) => point.value)
      .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
    if (values.length === 0) return null
    const sum = values.reduce((acc, value) => acc + value, 0)
    return { avg: sum / values.length, min: Math.min(...values) }
  }
  const mirrorFps = fpsStats('mirror_fps')
  const appFps = fpsStats('app_fps')
  const primaryFps = mirrorFps ?? appFps
  const fpsParts: string[] = []
  if (mirrorFps) fpsParts.push(`镜像均 ${mirrorFps.avg.toFixed(1)} / 最低 ${mirrorFps.min.toFixed(1)}`)
  if (appFps) fpsParts.push(`应用均 ${appFps.avg.toFixed(1)} / 最低 ${appFps.min.toFixed(1)}`)

  const memoryPoints = d?.tracks.memory?.points ?? []
  const pssValues = memoryPoints
    .map((point) => Number(point.pss_kb))
    .filter((value) => Number.isFinite(value))
  const memoryPeak = pssValues.length > 0 ? formatBytes(Math.max(...pssValues) * 1024) : '—'

  const batteryPoints = d?.tracks.battery?.points ?? []
  const levels = batteryPoints
    .map((point) => Number(point.level))
    .filter((value) => Number.isFinite(value))
  const batteryDelta = levels.length > 1 ? levels[levels.length - 1]! - levels[0]! : null

  return [
    {
      key: 'duration',
      label: '运行时长',
      value: durationText,
      hint: totalSteps > 0 ? `共 ${totalSteps} 个节点` : '无节点数据',
    },
    {
      key: 'steps',
      label: '节点结果',
      value: `${passed} 通过 / ${failed} 失败`,
      hint: skipped > 0 ? `跳过 ${skipped} · 共 ${totalSteps} 个节点` : `共 ${totalSteps} 个节点`,
    },
    {
      key: 'fps',
      label: '帧率 (fps)',
      value: primaryFps ? `平均 ${primaryFps.avg.toFixed(1)}` : '—',
      hint: fpsParts.length > 0 ? fpsParts.join(' · ') : '本次运行无帧率采样',
    },
    {
      key: 'memory',
      label: '内存峰值 (PSS)',
      value: memoryPeak,
      hint: memoryPoints.length > 0 ? `${memoryPoints.length} 个采样点` : '本次运行无内存采样',
    },
    {
      key: 'battery',
      label: '电量',
      value: levels.length > 0 ? `${levels[0]}% → ${levels[levels.length - 1]}%` : '—',
      hint:
        batteryDelta !== null
          ? `变化 ${batteryDelta > 0 ? '+' : ''}${batteryDelta}%`
          : '本次运行无电量采样',
    },
  ]
})

/** 采样桶/框选/缩放后只显示子区间时，给一个明确的窗口提示。 */
const narrowedWindow = computed(() => {
  if (!data.value) return null
  if (!selection.value && !zoom.value) return null
  return { start: data.value.selection.start, end: data.value.selection.end }
})

const networkHost = ref('')
const networkResult = ref('')
const networkCursor = ref<string | null>(null)
const logcatQ = ref('')
const logcatCursor = ref<string | null>(null)

const params = computed<TimelineQueryParams>(() => {
  const window = selection.value ?? zoom.value
  return {
    from: window?.start,
    to: window?.end,
    layers: TIMELINE_LAYERS_PARAM,
    buckets: zoom.value || selection.value ? 800 : undefined,
    kind: selection.value?.kind,
    logcat_limit: 200,
    logcat_cursor: networkCursor.value ? undefined : logcatCursor.value,
    logcat_q: logcatQ.value || undefined,
    network_limit: 200,
    network_cursor: networkCursor.value,
    network_host: networkHost.value || undefined,
    network_result: networkResult.value || undefined,
  }
})

const timelineQuery = useRunTimeline(computed(() => (validId.value ? runId.value : undefined)), params)
const data = computed<RunTimeline | null>(() => timelineQuery.data.value ?? null)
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
const visibleSelectedStep = computed(() =>
  data.value?.steps.find((step) => step.step_result_id === selectedStep.value?.step_result_id) ?? null,
)

function stepStatusLabel(status: string): string {
  return ({ passed: '成功', failed: '失败', error: '错误', skipped: '跳过' } as Record<string, string>)[status] ?? status
}
function stepStatusClass(status: string): string {
  if (status === 'failed' || status === 'error') return 'failed'
  if (status === 'skipped') return 'skipped'
  return 'passed'
}

function resetWindow(): void {
  selection.value = null
  selectedStep.value = null
  zoom.value = null
  networkCursor.value = null
  logcatCursor.value = null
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
  networkCursor.value = null
  logcatCursor.value = null
}

function onSelectRange(payload: { startMs: number; endMs: number }): void {
  const { startMs, endMs } = runRange.value
  selection.value = selectionFromCustom(payload.startMs, payload.endMs, startMs, endMs)
  selectedStep.value = null
  networkCursor.value = null
  logcatCursor.value = null
}

function onZoomRange(payload: { from: string; to: string } | null): void {
  zoom.value = payload ? { start: payload.from, end: payload.to } : null
  selection.value = null
  selectedStep.value = null
  networkCursor.value = null
  logcatCursor.value = null
}

function onSelectStep(step: TimelineStep): void {
  // 选中节点只做题注/联动高亮，不把查询窗口缩到该节点，否则其余节点和曲线都会消失。
  selectedStep.value = step
  selection.value = null
  networkCursor.value = null
  logcatCursor.value = null
}

function onSelectNode(node: TimelineNode): void {
  const step = data.value?.steps.find((item) => item.step_id === node.step_id)
  selectedStep.value = step ?? null
  selection.value = null
  networkCursor.value = null
  logcatCursor.value = null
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
        <el-button :icon="Refresh" :loading="timelineQuery.isFetching.value" @click="timelineQuery.refetch()">刷新</el-button>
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
          <span class="tl-kpi-label">{{ card.label }}</span>
          <strong class="tl-kpi-value">{{ card.value }}</strong>
          <span class="tl-kpi-hint">{{ card.hint }}</span>
        </div>
      </div>

      <TimelineLayerStatus :data="data" />

      <section class="card tl-chart-card">
        <div class="card-head">
          <h2>运行指标与节点</h2>
          <div class="tl-legend">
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
            <span class="hint">横轴：时间 · 节点：<span class="tl-dot pass" />成功 <span class="tl-dot skipped" />跳过 <span class="tl-dot failed" />失败 · 选中的指标叠加显示</span>
          </div>
        </div>
        <div class="card-body">
          <div v-if="narrowedWindow" class="tl-window-bar">
            <span>
              当前窗口：<strong class="code-text">{{ formatDateTime(narrowedWindow.start) }} - {{ formatDateTime(narrowedWindow.end) }}</strong>
            </span>
            <button type="button" class="tl-window-reset" @click="resetWindow">回到全段</button>
          </div>
          <Notice v-if="curveNotice" severity="info" class="tl-curve-notice">
            {{ curveNotice }}
          </Notice>
          <div v-if="data.series.app_fps?.gaps.length || data.series.mirror_fps?.gaps.length" class="tl-gaps">
            断点：
            <span v-for="(gap, index) in [...(data.series.app_fps?.gaps ?? []), ...(data.series.mirror_fps?.gaps ?? [])]" :key="index" class="tl-gap-chip">
              {{ formatDateTime(gap.start) }} → {{ formatDateTime(gap.end) }}
            </span>
          </div>
          <TimelineChart
            ref="chartRef"
            :data="data"
            :visible-metrics="visibleMetrics"
            :visible-tracks="visibleTracks"
            :selected-step-id="selectedStep?.step_id ?? null"
            @pick-at="onPickAt"
            @select-node="onSelectStep"
            @select-range="onSelectRange"
            @zoom-range="onZoomRange"
          />
          <div class="tl-node-info" :class="visibleSelectedStep ? `s-${stepStatusClass(visibleSelectedStep.status)}` : ''">
            <template v-if="visibleSelectedStep">
              <span class="tl-node-badge">{{ stepStatusLabel(visibleSelectedStep.status) }}</span>
              <strong>{{ visibleSelectedStep.name }}</strong>
              <span class="code-text muted">{{ visibleSelectedStep.step_id }}</span>
              <span class="hint">类型 {{ visibleSelectedStep.type || '—' }} · 耗时 {{ formatDuration(visibleSelectedStep.duration_ms) }}</span>
              <span class="hint code-text">{{ formatDateTime(visibleSelectedStep.started_at) }} ~ {{ formatDateTime(visibleSelectedStep.ended_at) }}</span>
              <span v-if="visibleSelectedStep.error" class="tl-node-error">
                {{ typeof visibleSelectedStep.error === 'object' && visibleSelectedStep.error && 'message' in visibleSelectedStep.error ? String(visibleSelectedStep.error.message) : JSON.stringify(visibleSelectedStep.error) }}
              </span>
            </template>
            <span v-else class="hint">点击曲线上的彩色节点或右侧步骤列表，查看节点信息并联动时间窗证据</span>
          </div>
          <div class="tl-gap-note hint">
            曲线按各自采样间隔独立采样、不合并也不求平均；缺口不插值、不连线（value=null 与真实 0 分开）。
          </div>
        </div>
      </section>

      <div class="tl-bottom">
        <section class="card">
          <div class="card-head"><h2>步骤与节点</h2><span class="hint">键盘可操作</span></div>
          <div class="card-body">
            <TimelineStepList
              :data="data"
              :active-step-id="selectedStep?.step_id ?? data.selection.step_id"
              @select-step="onSelectStep"
              @select-node="onSelectNode"
            />
          </div>
        </section>

        <TimelineSelectionDetail
          :data="data"
          :network-host="networkHost"
          :network-result="networkResult"
          :logcat-q="logcatQ"
          @network-filter="onNetworkFilter"
          @logcat-filter="onLogcatFilter"
        />
      </div>
    </template>
  </div>
</template>
