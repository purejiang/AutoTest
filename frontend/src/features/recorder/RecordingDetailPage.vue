<script setup lang="ts">
// 录制详情：停止后为「双栏」（左侧回放 + 事件详情，右侧事件流），
// 录制中/暂停中整页切换为会话态（实时镜像 + REC + 事件流 + 标记自定义节点）。
import { useQueryClient } from '@tanstack/vue-query'
import { ElMessage, ElMessageBox } from 'element-plus'
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { describeApiError, put } from '@/api/client'
import {
  useBulkDeleteRecordingEvents,
  useConvertRecording,
  useDeleteRecording,
  useDeleteRecordingEvent,
  useDeleteRecordingVideo,
  usePauseRecording,
  useRecording,
  useRecordingEvents,
  useResumeRecording,
  useStopRecording,
  type ConvertRecordingPayload,
} from '@/api/recordings'
import { useRecordingEventsWs } from '@/api/useRecordingEventsWs'
import { useScripts, scriptKeys } from '@/api/scripts'
import { useDevices } from '@/api/devices'
import type { RecordingEvent, Script, ScriptData } from '@/types/api'
import { parseRecordingVideoMeta } from './lib/recordingVideo'
import { mergeCustomSteps, type CustomNodeDraft } from './lib/customNodes'
import { videoFallbackNotice } from './lib/recordingState'
import type { ConvertScopeKind } from './lib/convertScope'
import ConvertToScriptDialog, { type ConvertSubmitOptions } from './ConvertToScriptDialog.vue'
import RecordingEventDetail from './RecordingEventDetail.vue'
import RecordingPlayback from './RecordingPlayback.vue'
import RecordingSessionView from './RecordingSessionView.vue'
import RecordingStepsPanel from './RecordingStepsPanel.vue'
import RecordingSummaryCard from './RecordingSummaryCard.vue'
import { formatDateTime, recordingModeMeta, recordingStatusMeta } from '@/lib/format'
import { notifyBulkDeleteResult } from '@/lib/bulk'
import PageHead from '@/components/PageHead.vue'
import SignalIcon from '@/components/SignalIcon.vue'
import StatusTag from '@/components/StatusTag.vue'
import Notice from '@/components/Notice.vue'

const MAX_EVENTS = 1000

const route = useRoute()
const router = useRouter()
const queryClient = useQueryClient()
const id = computed(() => String(route.params.id ?? ''))

const recordingQuery = useRecording(id)
const recording = computed(() => recordingQuery.data.value)
const isLive = computed(
  () => recording.value?.status === 'recording' || recording.value?.status === 'paused',
)
const isStopped = computed(() => recording.value?.status === 'stopped')

// WS 实时事件：只有录制中/暂停中才连接；断线重连由 composable 负责，失败时由下面的 REST 轮询兜底。
const recordingWs = useRecordingEventsWs(id, { enabled: isLive, maxEvents: MAX_EVENTS })
const eventsQuery = useRecordingEvents(id, {
  limit: MAX_EVENTS,
  // 仅在 active && WS 未连通时回退 4s 轮询；WS 正常或进入终态后关闭轮询。
  refetchInterval: computed(() => (isLive.value && !recordingWs.connected.value ? 4000 : false)),
})
const pauseMutation = usePauseRecording(id)
const resumeMutation = useResumeRecording(id)
const stopMutation = useStopRecording(id)
const deleteEventMutation = useDeleteRecordingEvent(id)
const deleteVideoMutation = useDeleteRecordingVideo()
const bulkDeleteEventsMutation = useBulkDeleteRecordingEvents(id)
const convertMutation = useConvertRecording(id)
const deleteRecordingMutation = useDeleteRecording()
const selectedStepSeqs = ref<number[]>([])
const selectedEvents = computed(() =>
  events.value.filter((event) => selectedStepSeqs.value.includes(event.seq)),
)
const selectedSeq = ref<number | null>(null)
/** 播放头经过的最新事件：事件流"当前事件"高亮（与点击选中区分）。 */
const activeSeq = ref<number | null>(null)
const playbackRef = ref<{ seekToSeq: (seq: number) => void } | null>(null)
const videoMeta = computed(() => parseRecordingVideoMeta(recording.value))
const devicesQuery = useDevices({ refetchInterval: false, suppressError: true })
const deviceLabel = computed(() => {
  const serial = recording.value?.serial
  if (!serial) return ''
  const device = devicesQuery.data.value?.find((item) => item.serial === serial)
  if (!device) return ''
  return [device.brand, device.model].filter(Boolean).join(' ')
})

/** 录制中通过 WS 删除事件时，后端已删除的 seq 不再从 WS 缓冲区复活。 */
const suppressedSeqs = ref<Set<number>>(new Set())

const restEvents = computed(() => eventsQuery.data.value?.items ?? [])
const events = computed<RecordingEvent[]>(() => {
  const merged = new Map<number, RecordingEvent>()
  for (const event of restEvents.value) merged.set(event.seq, event)
  for (const event of recordingWs.events.value) merged.set(event.seq, event)
  const ordered = [...merged.values()]
    .filter((event) => !suppressedSeqs.value.has(event.seq))
    .sort((a, b) => a.seq - b.seq)
  return ordered.length > MAX_EVENTS ? ordered.slice(ordered.length - MAX_EVENTS) : ordered
})
/** REST event_count 是权威值；WS/内存事件只用于实时增长时兜底。 */
const eventCount = computed(() => Math.max(recording.value?.event_count ?? 0, events.value.length))
const selectedEvent = computed(
  () => events.value.find((event) => event.seq === selectedSeq.value) ?? null,
)
const selectedIndex = computed(() =>
  selectedEvent.value ? events.value.findIndex((event) => event.seq === selectedEvent.value?.seq) : -1,
)
const statusMeta = computed(() => recordingStatusMeta(recording.value?.status))
const modeMeta = computed(() => recordingModeMeta(recording.value?.mode))
const hasScript = computed(() => Boolean(recording.value?.script_id))
const videoFallback = computed(() => videoFallbackNotice(recording.value))

// 同一录制可多次生成脚本：脚本文件里带 origin_recording_id，按它查出全部“分段脚本”。
const generatedScriptsQuery = useScripts(
  computed(() => ({ origin_recording_id: id.value, limit: 100, offset: 0 })),
  { enabled: isStopped },
)
const generatedScripts = computed(() =>
  (generatedScriptsQuery.data.value?.items ?? []).filter(
    (script) => String(script.origin_recording_id ?? '') === id.value,
  ),
)
const hasGeneratedScript = computed(() => hasScript.value || generatedScripts.value.length > 0)
const convertLabel = computed(() => (hasGeneratedScript.value ? '再生成脚本' : '转脚本'))

const captureError = computed(() => {
  const value = recording.value?.meta?.capture_error
  return typeof value === 'string' ? value.trim() : ''
})

const liveHint = computed(() => {
  if (recording.value?.status === 'paused') return '已暂停，事件不会追加'
  if (!recordingWs.connected.value) {
    return recordingWs.reconnectAttempt.value > 0
      ? `实时连接中断，正在第 ${recordingWs.reconnectAttempt.value} 次重连（暂时每 4 秒刷新）`
      : '实时连接建立中（暂时每 4 秒刷新）'
  }
  return eventCount.value > 0 ? '' : '等待第 1 个事件…'
})

const convertOpen = ref(false)
const convertInitialScope = ref<ConvertScopeKind>('all')
const autoConvertHandled = ref(false)
const convertError = ref('')
/** 脚本已生成、只剩自定义节点写入失败时的重试上下文。 */
const retryWrite = ref<{ scriptId: string; data: ScriptData; options: ConvertSubmitOptions; warnings: unknown[] } | null>(
  null,
)
/** 录制中标记 / 转脚本弹窗里编辑的自定义节点（前端暂存，转脚本时追加）。 */
const customNodes = ref<CustomNodeDraft[]>([])

function selectEvent(seq: number): void {
  selectedSeq.value = seq
  playbackRef.value?.seekToSeq(seq)
}

function moveEventSelection(delta: number): void {
  if (selectedIndex.value < 0) return
  const next = events.value[Math.min(events.value.length - 1, Math.max(0, selectedIndex.value + delta))]
  if (next) selectEvent(next.seq)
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
      void recordingQuery.refetch()
    },
  })
}

function suppressSeqs(seqs: number[]): void {
  const next = new Set(suppressedSeqs.value)
  for (const seq of seqs) next.add(seq)
  suppressedSeqs.value = next
}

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
  try {
    const result = await bulkDeleteEventsMutation.mutateAsync(seqs)
    notifyBulkDeleteResult(result, '事件')
    const failed = new Set((Array.isArray(result.failed) ? result.failed : []).map((item) => Number(item.id)))
    suppressSeqs(seqs.filter((seq) => !failed.has(seq)))
    selectedStepSeqs.value = []
    await Promise.all([eventsQuery.refetch(), recordingQuery.refetch()])
  } catch {
    // 全局错误提示
  }
}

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

/** 把自定义节点追加到已生成的脚本并 PUT 写回；失败时保留重试上下文，避免重复生成脚本。 */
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
  // 用当前弹窗里的自定义节点重试（失败后允许先编辑/删除再写回）。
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

async function pauseRecording(): Promise<void> {
  pauseMutation.mutate(undefined, { onSuccess: () => ElMessage.success('录制已暂停') })
}

function resumeRecording(): void {
  resumeMutation.mutate(undefined, { onSuccess: () => ElMessage.success('录制已继续') })
}

async function stopRecording(): Promise<void> {
  try {
    await ElMessageBox.confirm('停止后不能再追加事件，但可以转脚本。', '停止录制', {
      type: 'warning',
      confirmButtonText: '停止',
      cancelButtonText: '取消',
    })
  } catch {
    return
  }
  stopMutation.mutate(undefined, {
    async onSuccess() {
      ElMessage.success('录制已停止')
      await Promise.all([recordingQuery.refetch(), eventsQuery.refetch()])
    },
  })
}

function addCustomNode(draft: CustomNodeDraft): void {
  customNodes.value = [...customNodes.value, draft]
  ElMessage.success(`已标记自定义节点「${draft.name}」`)
}

async function removeEvent(seq: number): Promise<void> {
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
      suppressSeqs([seq])
      selectedStepSeqs.value = []
      void eventsQuery.refetch()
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
      void router.push('/recorder')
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

watch(
  () => [recording.value?.id, route.query.action] as const,
  () => openConvertFromQuery(),
  { immediate: true },
)

// WS state 状态变化（尤其是 stopped）时刷新 recording，保持摘要/按钮状态一致。
watch(
  () => recordingWs.status.value,
  (next, previous) => {
    if (!next || next === previous) return
    if (next !== recording.value?.status) void recordingQuery.refetch()
    if (next === 'stopped') void eventsQuery.refetch()
  },
)

// 外部停止（非本页点停止）时补一次事件请求。
watch(
  () => recording.value?.status,
  (next, previous) => {
    if (next === 'stopped' && previous && previous !== 'stopped') void eventsQuery.refetch()
  },
)

watch(id, () => {
  suppressedSeqs.value = new Set()
  selectedSeq.value = null
  customNodes.value = []
  convertError.value = ''
  retryWrite.value = null
})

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
</script>

<template>
  <div v-if="recordingQuery.isLoading.value" class="page">
    <el-skeleton :rows="10" animated />
  </div>

  <div v-else-if="recordingQuery.isError.value || !recording" class="page">
    <el-result icon="warning" title="录制加载失败" :sub-title="describeApiError(recordingQuery.error.value)">
      <template #extra>
        <el-button @click="refreshAll">重试</el-button>
        <el-button type="primary" @click="router.push('/recorder')">返回录制草稿</el-button>
      </template>
    </el-result>
  </div>

  <!-- 录制中 / 暂停中：整页会话态 -->
  <RecordingSessionView
    v-else-if="isLive"
    :recording="recording"
    :events="events"
    :event-count="eventCount"
    :ws-connected="recordingWs.connected.value"
    :live-hint="liveHint"
    :custom-nodes="customNodes"
    :pause-pending="pauseMutation.isPending.value"
    :resume-pending="resumeMutation.isPending.value"
    :stop-pending="stopMutation.isPending.value"
    :capture-error="captureError"
    @back="router.push('/recorder')"
    @pause="pauseRecording"
    @resume="resumeRecording"
    @stop="stopRecording"
    @add-custom-node="addCustomNode"
  />

  <!-- 已停止：双栏详情 -->
  <div v-else class="page recorder-detail">
    <PageHead
      :title="recording.name || recording.id"
      :subtitle="`${recording.id} · ${recording.serial || '—'} · ${formatDateTime(recording.started_at)}`"
      @back="router.push('/recorder')"
    >
      <template #back><SignalIcon name="arrow-left" :size="15" /></template>
      <template #title-extra>
        <StatusTag :tone="statusMeta.tone">{{ statusMeta.label }}</StatusTag>
        <StatusTag :tone="modeMeta.tone">{{ modeMeta.label }}</StatusTag>
        <StatusTag v-if="videoMeta" :tone="videoMeta.segments.length > 0 ? 'green' : 'gray'" dot>
          {{ videoMeta.segments.length > 0 ? '可回放' : '无录屏' }}
        </StatusTag>
      </template>
      <template #actions>
        <el-button v-if="isStopped && recording.script_id" @click="openScript">
          <SignalIcon name="script" :size="13" />
          打开脚本
        </el-button>
        <el-button v-if="isStopped" :type="recording.script_id ? 'default' : 'primary'" @click="primaryConvert">
          <SignalIcon name="sparkles" :size="13" />
          {{ convertLabel }}
        </el-button>
        <el-button v-if="isStopped" type="danger" plain @click="removeRecording">
          <SignalIcon name="trash" :size="13" />
          删除
        </el-button>
      </template>
    </PageHead>

    <Notice v-if="captureError" severity="danger" title="触摸采集中断">
      <div class="row wrap">
        <span>{{ captureError }}</span>
        <span class="hint">该录制可能不完整，建议重新创建。</span>
      </div>
    </Notice>

    <Notice
      v-if="eventsQuery.isError.value && !recordingWs.connected.value"
      severity="danger"
      title="事件加载失败"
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

    <RecordingSummaryCard
      :recording="recording"
      :events="events"
      :scripts="generatedScripts"
      :device-label="deviceLabel"
      :video-meta="videoMeta"
      @open-script="openScriptById"
    />

    <div class="recorder-detail-grid">
      <div class="recorder-detail-left">
        <RecordingPlayback
          ref="playbackRef"
          :recording="recording"
          :events="events"
          :selected-seq="selectedSeq"
          @select-event="selectEvent"
          @active-event="activeSeq = $event"
          @delete-video="removeVideo"
        />
        <RecordingEventDetail
          :event="selectedEvent"
          :index="selectedIndex"
          :total="events.length"
          :is-live="false"
          :started-at="recording.started_at"
          @previous="moveEventSelection(-1)"
          @next="moveEventSelection(1)"
          @seek="selectEvent"
          @delete="removeEvent"
        />
      </div>

      <RecordingStepsPanel
        v-model:selected-seqs="selectedStepSeqs"
        class="recorder-detail-right"
        :events="events"
        :event-count="eventCount"
        :selected-seq="selectedSeq"
        :active-seq="activeSeq"
        :started-at="recording.started_at"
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
      :error="convertError"
      @submit="handleConvert"
      @retry="retryCustomWrite"
    />
  </div>
</template>

<style scoped>
.recorder-detail-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.45fr) minmax(360px, 0.9fr);
  gap: 10px;
  align-items: start;
}

.recorder-detail-left {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 10px;
}

.recorder-detail-right {
  min-width: 0;
  max-height: calc(100vh - var(--top) - var(--status) - 220px);
  min-height: 420px;
  position: sticky;
  top: 8px;
}

@media (max-width: 1180px) {
  .recorder-detail-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .recorder-detail-right {
    position: static;
    max-height: 560px;
  }
}
</style>