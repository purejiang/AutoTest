<script setup lang="ts">
// 录制详情面板（master-detail 右侧 / 深链 /recorder/:id 复用）：
// 对齐 v0.3 mockup：标题 + 草稿 tag + meta、回放/转为脚本、事件摘要四统计、
// 来源/设备/分辨率/触控合并行、时间轴（播放头 + 1x/2x）、事件列表。
// 录制中会话态不在这里渲染（由 RecordingSessionHost 全屏接管）。
import { useQueryClient } from '@tanstack/vue-query'
import { ElMessage, ElMessageBox } from 'element-plus'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { describeApiError, put } from '@/api/client'
import {
  useBulkDeleteRecordingEvents,
  useConvertRecording,
  useDeleteRecording,
  useDeleteRecordingEvent,
  useDeleteRecordingVideo,
  useRecording,
  useRecordingEvents,
  type ConvertRecordingPayload,
} from '@/api/recordings'
import { useScripts, scriptKeys } from '@/api/scripts'
import { useDevices } from '@/api/devices'
import { useSettings } from '@/api/settings'
import type { RecordingEvent, Script, ScriptData } from '@/types/api'
import { formatDateTime, recordingModeMeta } from '@/lib/format'
import { notifyBulkDeleteResult } from '@/lib/bulk'
import Notice from '@/components/Notice.vue'
import SignalIcon from '@/components/SignalIcon.vue'
import StatusTag from '@/components/StatusTag.vue'

import ConvertToScriptDialog, { type ConvertSubmitOptions } from './ConvertToScriptDialog.vue'
import RecorderPlayerOverlay from './RecorderPlayerOverlay.vue'
import ScreenshotPreviewDialog from './ScreenshotPreviewDialog.vue'
import RecorderTimeline from './RecorderTimeline.vue'
import RecordingStepsPanel from './RecordingStepsPanel.vue'
import { mergeCustomSteps, type CustomNodeDraft } from './lib/customNodes'
import { getCustomNodeDrafts, setCustomNodeDrafts } from './lib/customNodeDraftStore'
import type { ConvertScopeKind } from './lib/convertScope'
import { buildDetailTimeline } from './lib/detailTimeline'
import {
  eventCoordText,
  eventFrameLabel,
  eventScreenshotAgeMs,
  eventScreenshotAgeText,
  eventScreenshotUrl,
} from './lib/eventDisplay'
import { eventPoint, findEventPoint, parseRecordingVideoMeta } from './lib/recordingVideo'
import {
  recordingDateLabel,
  recordingDurationShort,
  recordingInputRuns,
  recordingResolution,
  recordingRowState,
  recordingStatBuckets,
  recordingTouchMergeText,
  videoFallbackNotice,
} from './lib/recordingState'
import { activePointAt, neighbourPoint, type PlaybackRate } from './lib/timelineLink'

const MAX_EVENTS = 1000

const props = defineProps<{
  recordingId: string
}>()

const emit = defineEmits<{ deleted: [id: string] }>()

const route = useRoute()
const router = useRouter()
const queryClient = useQueryClient()
const id = computed(() => props.recordingId)

const recordingQuery = useRecording(id)
const recording = computed(() => recordingQuery.data.value)
const eventsQuery = useRecordingEvents(id, { limit: MAX_EVENTS })
const deleteRecordingMutation = useDeleteRecording()
const deleteVideoMutation = useDeleteRecordingVideo()
const deleteEventMutation = useDeleteRecordingEvent(id)
const bulkDeleteEventsMutation = useBulkDeleteRecordingEvents(id)
const convertMutation = useConvertRecording(id)
const devicesQuery = useDevices({ refetchInterval: false, suppressError: true })
const settingsQuery = useSettings()

const events = computed<RecordingEvent[]>(() => {
  const list = [...(eventsQuery.data.value?.items ?? [])].sort((a, b) => a.seq - b.seq)
  return list.length > MAX_EVENTS ? list.slice(list.length - MAX_EVENTS) : list
})
const eventCount = computed(() => Math.max(recording.value?.event_count ?? 0, events.value.length))
const rowState = computed(() => recordingRowState(recording.value ?? { status: 'stopped', script_id: null }))
const modeMeta = computed(() => recordingModeMeta(recording.value?.mode))
const videoMeta = computed(() => parseRecordingVideoMeta(recording.value))
const hasVideo = computed(() => (videoMeta.value?.segments.length ?? 0) > 0)
const videoFallback = computed(() => videoFallbackNotice(recording.value))
const captureError = computed(() => {
  const value = recording.value?.meta?.capture_error
  return typeof value === 'string' ? value.trim() : ''
})

const deviceLabel = computed(() => {
  const serial = recording.value?.serial
  if (!serial) return ''
  const device = devicesQuery.data.value?.find((item) => item.serial === serial)
  if (!device) return ''
  return [device.brand, device.model].filter(Boolean).join(' ') || device.serial
})
const sourceDevice = computed(() => {
  const label = deviceLabel.value || recording.value?.serial || '—'
  return `${modeMeta.value.label} · ${label}`
})
const resolutionText = computed(() => {
  const resolution = recordingResolution(recording.value)
  const raw = settingsQuery.data.value?.effective?.['scrcpy.max_fps']
  const fps = Number(raw)
  if (resolution === '—' || !Number.isFinite(fps) || fps <= 0) return resolution
  return `${resolution} · ${fps} fps`
})
const sourceResolution = computed(() => recordingResolution(recording.value))
const defaultTargetMode = computed<'point' | 'element'>(() =>
  settingsQuery.data.value?.effective?.['recording.target_mode'] === 'point' ? 'point' : 'element',
)
const mergeText = computed(() => recordingTouchMergeText(events.value))
const durationShort = computed(() =>
  recording.value ? recordingDurationShort(recording.value) : '—',
)
const dateLabel = computed(() =>
  recording.value ? recordingDateLabel(recording.value.started_at ?? recording.value.created_at) : '—',
)
const docMeta = computed(() => {
  if (!recording.value) return ''
  const videoText = hasVideo.value
    ? '含屏幕录制'
    : videoMeta.value
      ? `无录屏（${videoMeta.value.status}）`
      : '无录屏'
  return `${eventCount.value} 个事件 · ${durationShort.value} · ${videoText} · ${dateLabel.value}`
})
const stats = computed(() => recordingStatBuckets(events.value))
const hintText = computed(() =>
  recordingInputRuns(events.value) > 0
    ? '转换脚本前可删除误触；连续输入会还原为带真实间隔的节点。'
    : '转换脚本前可删除误触；操作间隔会还原为节点延迟。',
)

// ---------------------------------------------------------------- 播放头 / 回放
const timeline = computed(() =>
  recording.value
    ? buildDetailTimeline(recording.value, events.value)
    : { segments: [], totalMs: 0, events: [], },
)
const currentMs = ref(0)
const playing = ref(false)
const speed = ref<PlaybackRate>(1)
const playerOpen = ref(false)
const selectedSeq = ref<number | null>(null)
const selectedStepSeqs = ref<number[]>([])
const multiSelect = ref(false)
let simTimer: number | undefined
let simLast = 0

const activeSeq = computed<number | null>(
  () => activePointAt(timeline.value.events, currentMs.value)?.event.seq ?? null,
)
const currentSeq = computed(() => (playing.value ? activeSeq.value : (selectedSeq.value ?? activeSeq.value)))
const selectedEvent = computed(
  () => events.value.find((event) => event.seq === selectedSeq.value) ?? null,
)
const selectedIndex = computed(() =>
  selectedEvent.value ? events.value.findIndex((event) => event.seq === selectedEvent.value?.seq) : -1,
)
const selectedEvents = computed(() =>
  events.value.filter((event) => selectedStepSeqs.value.includes(event.seq)),
)
const activeEvent = computed(() =>
  activeSeq.value !== null ? (events.value.find((event) => event.seq === activeSeq.value) ?? null) : null,
)
const previewEvent = computed<RecordingEvent | null>(() => {
  // 播放中跟随播放头；暂停/未播放时显示用户选中事件。
  if (playing.value && activeEvent.value) return activeEvent.value
  if (selectedEvent.value) return selectedEvent.value
  return activeEvent.value
})
const previewUrl = computed(() => (previewEvent.value ? eventScreenshotUrl(previewEvent.value) : null))
// 新录制的截图落盘时已烘焙标记（payload.screenshot_annotated）；有标记时不再叠 CSS 点，避免两个圈
const previewAnnotated = computed(
  () => previewEvent.value?.payload?.screenshot_annotated === true,
)
// 大图预览：element-plus 自带 viewer 只显示原图，放大会丢掉点击特效；改成项目内的覆盖层预览
const shotPreviewOpen = ref(false)

function openShotPreview(): void {
  if (!previewUrl.value) return
  shotPreviewOpen.value = true
}
const previewLabel = computed(() => (previewEvent.value ? eventFrameLabel(previewEvent.value) : '未选择事件'))
const previewAgeMs = computed(() => {
  const event = previewEvent.value
  return event ? eventScreenshotAgeMs(event) : null
})
const previewAgeText = computed(() => {
  const event = previewEvent.value
  return event ? eventScreenshotAgeText(event) : null
})
const previewDetail = computed(() => {
  const event = previewEvent.value
  if (!event) return ''
  const confidence =
    event.confidence === 'low' ? '低置信度' : event.confidence === 'medium' ? '中置信度' : '高置信度'
  const reason = String(event.payload?.confidence_reason ?? '').trim()
  // 截图是「操作前采样帧」：明确标出比点击早多久，避免拿它和点击瞬间画面对比
  const shot = previewAgeText.value ? `截图${previewAgeText.value}` : ''
  return [eventCoordText(event), confidence, shot, reason].filter(Boolean).join(' · ')
})
/** 手机预览里的触控点位置（百分比）。 */
const screenSize = computed<{ width: number; height: number } | null>(() => {
  const meta = (recording.value?.meta ?? {}) as Record<string, unknown>
  const direct = Array.isArray(meta.screen) ? meta.screen : []
  if (direct.length >= 2 && Number(direct[0]) > 0 && Number(direct[1]) > 0) {
    return { width: Number(direct[0]), height: Number(direct[1]) }
  }
  const segment = videoMeta.value?.segments[0]
  const size = segment?.video_screen ?? segment?.screen
  if (Array.isArray(size) && Number(size[0]) > 0 && Number(size[1]) > 0) {
    return { width: Number(size[0]), height: Number(size[1]) }
  }
  return null
})
const previewPoint = computed(() => {
  const event = previewEvent.value
  const screen = screenSize.value
  if (!event || !screen) return null
  const point = eventPoint(event)
  if (!point) return null
  return {
    left: `${Math.min(100, Math.max(0, (point.x / screen.width) * 100))}%`,
    top: `${Math.min(100, Math.max(0, (point.y / screen.height) * 100))}%`,
  }
})

const replayLabel = computed(() => (playing.value ? '暂停' : '回放'))

function stopSimulation(): void {
  if (simTimer !== undefined) {
    window.clearInterval(simTimer)
    simTimer = undefined
  }
}

function startSimulation(): void {
  stopSimulation()
  simLast = performance.now()
  simTimer = window.setInterval(() => {
    const now = performance.now()
    const delta = Math.max(0, now - simLast) * speed.value
    simLast = now
    const next = currentMs.value + delta
    if (next >= timeline.value.totalMs) {
      currentMs.value = timeline.value.totalMs
      playing.value = false
      const point = activePointAt(timeline.value.events, timeline.value.totalMs)
      if (point) selectedSeq.value = point.event.seq
      stopSimulation()
      return
    }
    currentMs.value = next
  }, 100)
}

function toggleReplay(): void {
  if (playing.value) {
    playing.value = false
    stopSimulation()
    if (activeSeq.value !== null) selectedSeq.value = activeSeq.value
    return
  }
  if (!hasVideo.value && events.value.length === 0) return
  if (hasVideo.value) {
    playerOpen.value = true
    playing.value = true
    return
  }
  playing.value = true
  startSimulation()
}

function seekTo(contentMs: number): void {
  const total = timeline.value.totalMs
  currentMs.value = Math.min(total, Math.max(0, contentMs))
}

function onTimelineSeek(contentMs: number): void {
  seekTo(contentMs)
}

function onTimelineSpeed(rate: PlaybackRate): void {
  speed.value = rate
}

function selectEvent(seq: number): void {
  selectedSeq.value = seq
  const point = findEventPoint(timeline.value, seq)
  if (point) seekTo(point.contentMs)
}

function moveSelection(delta: number): void {
  const point = neighbourPoint(timeline.value.events, selectedSeq.value, delta)
  if (point) selectEvent(point.event.seq)
}

function onPlayerContent(contentMs: number): void {
  currentMs.value = contentMs
}

function onPlayerPlaying(value: boolean): void {
  playing.value = value
}

function closePlayer(): void {
  playerOpen.value = false
  playing.value = false
  stopSimulation()
}

onBeforeUnmount(() => stopSimulation())

// ---------------------------------------------------------------- 转脚本
const convertOpen = ref(false)
const convertInitialScope = ref<ConvertScopeKind>('all')
const autoConvertHandled = ref(false)
const convertError = ref('')
const retryWrite = ref<{ scriptId: string; data: ScriptData; options: ConvertSubmitOptions; warnings: unknown[] } | null>(null)
// 会话态标记的自定义节点在内存 store 里；这里读取并回写，停止后仍能继续编辑。
const customNodes = ref<CustomNodeDraft[]>(getCustomNodeDrafts(props.recordingId))

const generatedScriptsQuery = useScripts(
  computed(() => ({ origin_recording_id: id.value, limit: 100, offset: 0 })),
  { enabled: computed(() => recording.value?.status === 'stopped') },
)
const generatedScripts = computed(() =>
  (generatedScriptsQuery.data.value?.items ?? []).filter(
    (script) => String(script.origin_recording_id ?? '') === id.value,
  ),
)
const hasGeneratedScript = computed(
  () => Boolean(recording.value?.script_id) || generatedScripts.value.length > 0,
)
const convertLabel = computed(() => (hasGeneratedScript.value ? '再生成脚本' : '转为脚本'))

function openConvert(scope: ConvertScopeKind = 'all'): void {
  convertInitialScope.value = scope
  convertError.value = ''
  retryWrite.value = null
  convertOpen.value = true
}

function primaryConvert(): void {
  openConvert('all')
}

function openConvertFromSelection(): void {
  if (selectedEvents.value.length === 0) return
  openConvert('selected')
}

function scriptDataOf(result: Record<string, unknown>): ScriptData | null {
  const raw = result.data ?? (result.script as Script | undefined)?.data
  if (!raw || typeof raw !== 'object') return null
  const data = raw as Partial<ScriptData>
  if (!Array.isArray(data.steps)) return null
  return data as ScriptData
}

async function finishConvert(scriptId: string, options: ConvertSubmitOptions, warnings: unknown[]): Promise<void> {
  if (warnings.length > 0) {
    const first = warnings[0]
    const text =
      typeof first === 'string'
        ? first
        : first && typeof first === 'object'
          ? `${(first as { reason?: string }).reason ?? '低置信度事件'}${
              (first as { seq?: number }).seq !== undefined ? `（#${(first as { seq?: number }).seq}）` : ''
            }`
          : String(first)
    ElMessage.warning(`已生成脚本，但有 ${warnings.length} 条提示：${text}`)
  }
  convertOpen.value = false
  convertError.value = ''
  if (options.openEditor) {
    ElMessage.success(
      options.customNodes.length > 0 ? '已生成脚本（含自定义节点），正在打开编辑器' : '已生成脚本，正在打开编辑器',
    )
    await router.push(`/scripts/${scriptId}`)
  } else {
    ElMessage.success('已生成脚本（含自定义节点），可在关联脚本中打开')
    await Promise.all([recordingQuery.refetch(), generatedScriptsQuery.refetch()])
  }
}

async function writeCustomNodes(
  scriptId: string,
  data: ScriptData,
  options: ConvertSubmitOptions,
  warnings: unknown[],
): Promise<void> {
  const merged = mergeCustomSteps(data, options.customNodes)
  if (merged.errors.length > 0) {
    retryWrite.value = { scriptId, data, options, warnings }
    convertError.value = merged.errors[0]?.message ?? '自定义节点校验失败'
    return
  }
  try {
    const updated = await put<Script>(`/scripts/${encodeURIComponent(scriptId)}`, { data: merged.data })
    queryClient.setQueryData(scriptKeys.detail(scriptId), updated)
    retryWrite.value = null
  } catch (err) {
    retryWrite.value = { scriptId, data, options, warnings }
    convertError.value = describeApiError(err)
    ElMessage.error('脚本已生成，但自定义节点写入失败；可重试或到脚本库手动补节点')
    return
  }
  await finishConvert(scriptId, options, warnings)
}

async function retryCustomWrite(): Promise<void> {
  const pending = retryWrite.value
  if (!pending) return
  convertError.value = ''
  await writeCustomNodes(
    pending.scriptId,
    pending.data,
    { ...pending.options, customNodes: customNodes.value.map((draft) => ({ ...draft })) },
    pending.warnings,
  )
}

async function handleConvert(payload: ConvertRecordingPayload, options: ConvertSubmitOptions): Promise<void> {
  convertError.value = ''
  retryWrite.value = null
  try {
    const result = (await convertMutation.mutateAsync(payload)) as unknown as Record<string, unknown>
    const warnings = Array.isArray(result.warnings) ? result.warnings : []
    const scriptId =
      (result.script as Script | undefined)?.id ??
      (typeof result.script_id === 'string' ? result.script_id : undefined) ??
      (typeof result.id === 'string' ? result.id : undefined)
    if (!scriptId) {
      ElMessage.success('已生成脚本，请到脚本列表查看')
      convertOpen.value = false
      await router.push('/scripts')
      return
    }
    if (options.customNodes.length === 0) {
      await finishConvert(scriptId, options, warnings)
      return
    }
    const data = scriptDataOf(result)
    if (!data) {
      convertError.value = '转换结果缺少脚本数据，无法追加自定义节点'
      ElMessage.error('脚本已生成，但无法追加自定义节点')
      return
    }
    await writeCustomNodes(scriptId, data, options, warnings)
  } catch {
    // 全局错误提示
  }
}

function openScript(): void {
  if (recording.value?.script_id) void router.push(`/scripts/${recording.value.script_id}`)
}

function openScriptById(scriptId: string): void {
  if (!scriptId) return
  void router.push(`/scripts/${scriptId}`)
}

// ---------------------------------------------------------------- 删除 / 刷新
async function refreshAll(): Promise<void> {
  selectedStepSeqs.value = []
  await Promise.all([recordingQuery.refetch(), eventsQuery.refetch()])
}

async function bulkDeleteEvents(): Promise<void> {
  const seqs = selectedEvents.value.map((event) => event.seq)
  if (seqs.length === 0) return
  try {
    await ElMessageBox.confirm(
      `删除选中的 ${seqs.length} 个事件？删除后转脚本时不会包含这些事件；单条失败不会阻塞其他条。`,
      '批量删除事件',
      { type: 'warning', confirmButtonText: '删除选中', cancelButtonText: '取消' },
    )
  } catch {
    return
  }
  const result = await bulkDeleteEventsMutation.mutateAsync(seqs)
  notifyBulkDeleteResult(result, '事件')
  selectedStepSeqs.value = []
  multiSelect.value = false
  await refreshAll()
}

async function removeEvent(): Promise<void> {
  const seq = selectedSeq.value
  if (seq === null) return
  try {
    await ElMessageBox.confirm(`删除事件 #${seq}？删除后转脚本时不会包含该事件。`, '删除事件', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    })
  } catch {
    return
  }
  deleteEventMutation.mutate(seq, {
    onSuccess: () => {
      ElMessage.success(`已删除事件 #${seq}`)
      selectedStepSeqs.value = []
      selectedSeq.value = null
      void eventsQuery.refetch()
      void recordingQuery.refetch()
    },
  })
}

async function removeVideo(): Promise<void> {
  if (!recording.value) return
  try {
    await ElMessageBox.confirm(
      '只删除录屏文件，保留录制事件与脚本关联；删除后无法恢复。',
      '删除录制视频',
      { type: 'warning', confirmButtonText: '删除视频', cancelButtonText: '取消' },
    )
  } catch {
    return
  }
  deleteVideoMutation.mutate(recording.value.id, {
    onSuccess: () => {
      ElMessage.success('视频已删除')
      closePlayer()
      void recordingQuery.refetch()
    },
  })
}

async function removeRecording(): Promise<void> {
  if (!recording.value) return
  try {
    await ElMessageBox.confirm('录制与其事件会被永久删除。', '删除录制', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    })
  } catch {
    return
  }
  deleteRecordingMutation.mutate(recording.value.id, {
    onSuccess: () => {
      ElMessage.success('录制已删除')
      emit('deleted', recording.value?.id ?? id.value)
    },
  })
}

function openConvertFromQuery(): void {
  if (autoConvertHandled.value) return
  if (route.query.action !== 'to_script') return
  if (!recording.value) return
  autoConvertHandled.value = true
  openConvert()
  const next = { ...route.query }
  delete next.action
  void router.replace({ query: next })
}

// ---------------------------------------------------------------- 联动
watch(
  () => [recording.value?.id, route.query.action] as const,
  () => openConvertFromQuery(),
  { immediate: true },
)

watch(id, () => {
  selectedSeq.value = null
  selectedStepSeqs.value = []
  multiSelect.value = false
  customNodes.value = getCustomNodeDrafts(id.value)
  convertError.value = ''
  retryWrite.value = null
  currentMs.value = 0
  closePlayer()
})

watch(
  customNodes,
  (value) => setCustomNodeDrafts(id.value, value),
  { deep: true },
)

watch(convertOpen, (open) => {
  if (open) return
  convertError.value = ''
  retryWrite.value = null
})

watch(
  events,
  (list) => {
    if (list.length === 0) {
      selectedSeq.value = null
      return
    }
    if (!selectedSeq.value || !list.some((event) => event.seq === selectedSeq.value)) {
      selectedSeq.value = list[0]?.seq ?? null
    }
  },
  { immediate: true },
)

watch(
  () => timeline.value.totalMs,
  (total) => {
    if (currentMs.value > total) currentMs.value = total
  },
)

defineExpose({
  seek: seekTo,
  selectEvent,
  timeline,
})
</script>

<template>
  <section class="rec-detail">
    <div v-if="recordingQuery.isLoading.value" class="rec-detail-loading">
      <el-skeleton :rows="8" animated />
    </div>

    <div v-else-if="recordingQuery.isError.value || !recording" class="rec-detail-error">
      <el-result icon="warning" title="录制加载失败" :sub-title="describeApiError(recordingQuery.error.value)">
        <template #extra>
          <el-button @click="refreshAll">重试</el-button>
        </template>
      </el-result>
    </div>

    <template v-else>
      <header class="rec-dochead">
        <div class="rec-doc-main">
          <div class="rec-doc-title">
            <h2>{{ recording.name || recording.id }}</h2>
            <StatusTag :tone="rowState.tone">{{ rowState.label }}</StatusTag>
          </div>
          <div class="rec-doc-meta" :title="`${recording.id} · ${recording.serial || '—'}`">
            {{ docMeta }}
          </div>
        </div>
        <span class="spacer" />
        <el-button size="small" :disabled="!hasVideo && events.length === 0" @click="toggleReplay">
          <SignalIcon :name="playing ? 'pause' : 'play'" :size="12" />
          {{ replayLabel }}
        </el-button>
        <el-button size="small" type="primary" @click="primaryConvert">
          <SignalIcon name="script" :size="12" />
          {{ convertLabel }}
        </el-button>
        <el-dropdown trigger="click" placement="bottom-end">
          <button type="button" class="rec-more" aria-label="更多操作" title="更多操作">
            <SignalIcon name="more" :size="15" />
          </button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item v-if="recording.script_id" @click="openScript">打开最新脚本</el-dropdown-item>
              <el-dropdown-item v-if="hasVideo" @click="removeVideo">删除录屏</el-dropdown-item>
              <el-dropdown-item divided @click="removeRecording">删除录制</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </header>

      <div class="rec-detail-body">
        <Notice v-if="captureError" severity="danger" title="触摸采集中断" variant="compact">
          {{ captureError }}（录制可能不完整，建议重新创建。）
        </Notice>
        <Notice
          v-if="eventsQuery.isError.value"
          severity="danger"
          title="事件加载失败"
          variant="compact"
        >
          <div class="row wrap">
            <span>{{ describeApiError(eventsQuery.error.value) }}</span>
            <el-button size="small" @click="refreshAll">重试</el-button>
          </div>
        </Notice>
        <Notice
          v-if="videoFallback"
          :severity="videoFallback.severity"
          :title="videoFallback.title"
          variant="compact"
        >
          {{ videoFallback.description }}
        </Notice>

        <div class="rec-top">
          <div class="rec-phone" :title="previewUrl ? '点击放大截图' : previewLabel" @click="openShotPreview">
            <div class="rec-phone-frame">
              <div class="rec-phone-screen">
                <el-image
                  v-if="previewUrl"
                  :src="previewUrl"
                  fit="cover"
                  class="rec-phone-shot"
                />
                <div v-else class="rec-phone-empty">
                  <SignalIcon name="phone" :size="22" />
                  <span>{{ events.length > 0 ? '暂无截图' : '暂无事件' }}</span>
                </div>
                <i
                  v-if="previewPoint && !previewAnnotated"
                  class="rec-phone-point"
                  :style="previewPoint"
                  aria-hidden="true"
                />
                <b class="rec-phone-label">{{ previewLabel }}</b>
                <b v-if="previewAgeText" class="rec-phone-age" :title="'截图是操作前采样帧，比本次点击早 ' + ((previewAgeMs ?? 0) / 1000).toFixed(1) + 's'">
                  {{ previewAgeText }}
                </b>
              </div>
            </div>
            <span class="rec-phone-detail" :title="previewDetail">{{ previewDetail }}</span>
          </div>

          <div class="rec-summary">
            <div class="rec-summary-head">
              <span class="eyebrow">事件摘要</span>
              <span class="mono rec-summary-count">{{ eventCount }} events</span>
            </div>
            <div class="rec-stats">
              <div v-for="stat in stats" :key="stat.key" class="rec-stat">
                <b>{{ stat.count }}</b>
                <span>{{ stat.label }}</span>
              </div>
            </div>
            <div class="rec-infocard">
              <div class="rec-ir"><span>来源 / 设备</span><strong>{{ sourceDevice }}</strong></div>
              <div class="rec-ir"><span>分辨率</span><strong>{{ resolutionText }}</strong></div>
              <div class="rec-ir"><span>触控合并</span><strong>{{ mergeText }}</strong></div>
            </div>
            <div class="rec-hint">
              {{ hintText }}
              <template v-if="recording.ended_at"> · 结束于 {{ formatDateTime(recording.ended_at) }}</template>
            </div>
            <div v-if="generatedScripts.length > 0" class="rec-scripts">
              <span class="eyebrow">关联脚本</span>
              <button
                v-for="script in generatedScripts"
                :key="script.id"
                type="button"
                class="rec-script-chip"
                :class="{ latest: script.id === recording.script_id }"
                :title="`${script.name} · ${script.step_count ?? '?'} 步`"
                @click="openScriptById(script.id)"
              >
                {{ script.name }}
                <span v-if="script.id === recording.script_id" class="rec-script-latest">最新</span>
              </button>
            </div>
          </div>
        </div>

        <RecorderTimeline
          :timeline="timeline"
          :current-ms="currentMs"
          :speed="speed"
          :playing="playing"
          @seek="onTimelineSeek"
          @update:speed="onTimelineSpeed"
          @toggle-play="toggleReplay"
        />

        <div class="rec-events-head">
          <span class="eyebrow">事件列表</span>
          <span class="rec-events-hint">点击事件可跳转播放位置</span>
          <span class="spacer" />
          <el-button size="small" text :disabled="selectedIndex < 0" @click="moveSelection(-1)">
            上一个
          </el-button>
          <el-button
            size="small"
            text
            :disabled="selectedIndex < 0 || selectedIndex >= events.length - 1"
            @click="moveSelection(1)"
          >
            下一个
          </el-button>
          <el-button v-if="selectedSeq !== null" size="small" text type="danger" @click="removeEvent">
            <SignalIcon name="trash" :size="12" />
            删除事件
          </el-button>
          <el-button
            size="small"
            text
            :type="multiSelect ? 'primary' : 'default'"
            @click="multiSelect = !multiSelect"
          >
            {{ multiSelect ? '退出多选' : '多选' }}
          </el-button>
        </div>

        <RecordingStepsPanel
          class="rec-events"
          :events="events"
          :event-count="eventCount"
          :current-seq="currentSeq"
          v-model:selected-seqs="selectedStepSeqs"
          :started-at="recording.started_at"
          :selectable="multiSelect"
          @select="selectEvent"
          @generate="openConvertFromSelection"
          @delete-selected="bulkDeleteEvents"
        />
      </div>

      <ConvertToScriptDialog
        v-model:open="convertOpen"
        v-model:custom-nodes="customNodes"
        :retry-mode="Boolean(retryWrite)"
        :recording-name="recording.name || '录制'"
        :event-count="eventCount"
        :events="events"
        :selected-events="selectedEvents"
        :has-existing-script="hasGeneratedScript"
        :pending="convertMutation.isPending.value"
        :initial-scope="convertInitialScope"
        :default-target-mode="defaultTargetMode"
        :source-resolution="sourceResolution"
        :error="convertError"
        @submit="handleConvert"
        @retry="retryCustomWrite"
      />

      <RecorderPlayerOverlay
        v-if="playerOpen"
        :recording="recording"
        :events="events"
        :content-ms="currentMs"
        :speed="speed"
        :playing="playing"
        :selected-seq="selectedSeq"
        @close="closePlayer"
        @update:content-ms="onPlayerContent"
        @update:playing="onPlayerPlaying"
        @select-event="selectEvent"
      />

      <ScreenshotPreviewDialog
        :open="shotPreviewOpen"
        :url="previewUrl"
        :event="previewEvent"
        :screen="screenSize"
        :annotated="previewAnnotated"
        :age-ms="previewAgeMs"
        @close="shotPreviewOpen = false"
      />
    </template>
  </section>
</template>

<style scoped>
.rec-detail {
  display: flex;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
  height: 100%;
  background: var(--panel);
  border-left: 1px solid var(--line);
}

.rec-detail-loading,
.rec-detail-error {
  padding: 18px;
}

.rec-dochead {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  flex-wrap: wrap;
  min-height: 52px;
  padding: 7px 16px;
  border-bottom: 1px solid var(--line);
  background: var(--panel);
}

.rec-doc-main {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}

.rec-doc-title {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.rec-doc-title h2 {
  margin: 0;
  overflow: hidden;
  color: var(--ink);
  font-size: 14px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rec-doc-meta {
  overflow: hidden;
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 9.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rec-dochead .spacer {
  flex: 1;
}

.rec-more {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}

.rec-more:hover {
  border-color: var(--line);
  background: var(--panel-2);
  color: var(--ink);
}

.rec-detail-body {
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
  gap: 8px;
  padding: 12px 0 0;
  overflow: hidden;
}

.rec-detail-body > :deep(.app-notice) {
  margin: 0 16px;
}

.rec-top {
  display: flex;
  gap: 14px;
  flex: none;
  padding: 0 16px;
  min-height: 0;
}

.rec-phone {
  display: flex;
  width: 126px;
  flex: none;
  flex-direction: column;
  gap: 5px;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
  text-align: left;
}

.rec-phone-frame {
  width: 126px;
  height: 222px;
  padding: 4px;
  border-radius: 18px;
  background: linear-gradient(155deg, #333a45, #0b0d10);
  box-shadow: 0 20px 40px -18px rgba(0, 0, 0, 0.55);
}

.rec-phone-screen {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  border-radius: 15px;
  background: radial-gradient(90% 55% at 84% 102%, rgba(255, 154, 80, 0.3), transparent 62%),
    linear-gradient(168deg, #0f3a4c, #07131e);
}

.rec-phone-shot {
  width: 100%;
  height: 100%;
}

.rec-phone-age {
  position: absolute;
  right: 3px;
  bottom: 3px;
  padding: 1px 4px;
  border-radius: 4px;
  background: rgba(4, 6, 9, 0.72);
  color: var(--muted);
  font-family: var(--mono);
  font-size: 8.5px;
  font-weight: 500;
  letter-spacing: 0.02em;
}

.rec-phone-shot :deep(img) {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.rec-phone-empty {
  display: flex;
  width: 100%;
  height: 100%;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  color: #8b9bb4;
  font-size: 9px;
}

.rec-phone-point {
  position: absolute;
  width: 10px;
  height: 10px;
  border: 1.5px solid #fbbf24;
  border-radius: 50%;
  background: rgba(251, 191, 36, 0.25);
  box-shadow: 0 0 0 3px rgba(251, 191, 36, 0.18);
  transform: translate(-50%, -50%);
  pointer-events: none;
}

.rec-phone-label {
  position: absolute;
  top: 8px;
  left: 8px;
  right: 8px;
  overflow: hidden;
  padding: 2px 5px;
  border-radius: 4px;
  background: rgba(10, 14, 20, 0.78);
  color: #f8fafc;
  font-family: var(--mono);
  font-size: 8px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rec-phone-detail {
  overflow: hidden;
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 8.5px;
  text-align: center;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rec-summary {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 8px;
}

.rec-summary-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.eyebrow {
  color: var(--muted);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.rec-summary-count {
  color: var(--muted-2);
  font-size: 9.5px;
}

.rec-stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(64px, 1fr));
  gap: 1px;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--line);
}

.rec-stat {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 6px 10px;
  background: var(--panel-2);
}

.rec-stat b {
  color: var(--ink);
  font-family: var(--mono);
  font-size: 17px;
  font-weight: 600;
  line-height: 1.1;
}

.rec-stat span {
  color: var(--muted-2);
  font-size: 9.5px;
}

.rec-infocard {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 8px;
}

.rec-ir {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 5px 10px;
  border-bottom: 1px solid var(--line-soft);
  font-size: 10.5px;
}

.rec-ir:last-child {
  border-bottom: 0;
}

.rec-ir span {
  flex: none;
  color: var(--muted-2);
}

.rec-ir strong {
  overflow: hidden;
  color: var(--ink-2);
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rec-hint {
  overflow: hidden;
  color: var(--muted-2);
  font-size: 9.5px;
  line-height: 1.5;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rec-scripts {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  flex-wrap: wrap;
}

.rec-script-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 180px;
  height: 20px;
  padding: 0 7px;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--panel-2);
  color: var(--muted);
  font-size: 9.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}

.rec-script-chip:hover {
  border-color: var(--accent-line);
  color: var(--accent);
}

.rec-script-chip.latest {
  border-color: var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent);
}

.rec-script-latest {
  font-size: 8px;
  opacity: 0.8;
}

.rec-events-head {
  display: flex;
  align-items: center;
  gap: 7px;
  flex: none;
  flex-wrap: wrap;
  padding: 2px 16px 0;
}

.rec-events-hint {
  color: var(--muted-2);
  font-size: 9px;
}

.rec-events-head .spacer {
  flex: 1;
}

.rec-events {
  flex: 1;
  min-height: 0;
}

.rec-events :deep(.rec-steps) {
  padding: 0 10px;
}

@media (max-width: 1180px) {
  .rec-top {
    flex-direction: column;
  }

  .rec-phone {
    width: 100%;
  }

  .rec-phone-frame {
    display: none;
  }

  .rec-phone-detail {
    text-align: left;
  }
}
</style>