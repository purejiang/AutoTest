<script setup lang="ts">
import {
  ArrowLeft,
  Delete,
  Document,
  SwitchButton,
  VideoPause,
  VideoPlay,
} from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { describeApiError } from '@/api/client'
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
import { useScripts } from '@/api/scripts'
import { useDevices } from '@/api/devices'
import type { RecordingEvent } from '@/types/api'
import { parseRecordingVideoMeta } from './lib/recordingVideo'
import {
  eventCoordText,
  eventDurationText,
  eventScreenshotError,
  eventScreenshotUrl,
  eventTargetText,
  recordingKindMeta,
} from './lib/eventDisplay'
import type { ConvertScopeKind } from './lib/convertScope'
import ConvertToScriptDialog from './ConvertToScriptDialog.vue'
import RecordingPlayback from './RecordingPlayback.vue'
import RecordingStepsPanel from './RecordingStepsPanel.vue'
import RecordingSummaryCard from './RecordingSummaryCard.vue'
import {
  confidenceMeta,
  formatDateTime,
  formatTime,
  recordingModeMeta,
  recordingStatusMeta,
} from '@/lib/format'
import { notifyBulkDeleteResult } from '@/lib/bulk'
import PageHead from '@/components/PageHead.vue'
import StatusTag from '@/components/StatusTag.vue'
import Notice from '@/components/Notice.vue'

const MAX_EVENTS = 1000

const route = useRoute()
const router = useRouter()
const id = computed(() => String(route.params.id ?? ''))

const recordingQuery = useRecording(id)
const recording = computed(() => recordingQuery.data.value)
const isLive = computed(
  () => recording.value?.status === 'recording' || recording.value?.status === 'paused',
)
const isRecording = computed(() => recording.value?.status === 'recording')
const isPaused = computed(() => recording.value?.status === 'paused')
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
const isPhysical = computed(() => recording.value?.mode === 'physical')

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
  if (isPaused.value) return '已暂停，事件不会追加'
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
  convertOpen.value = true
}

/** 页头按钮：默认全部节点；勾选态的入口在节点列表批量条。 */
function primaryConvert(): void {
  openConvert('all')
}

function openConvertFromSelection(): void {
  if (selectedEvents.value.length === 0) return
  openConvert('selected')
}

async function handleConvert(payload: ConvertRecordingPayload): Promise<void> {
  try {
    const result = await convertMutation.mutateAsync(payload)
    const warnings = Array.isArray(result.warnings) ? result.warnings : []
    if (warnings.length > 0) {
      const first = warnings[0]
      const text =
        typeof first === 'string'
          ? first
          : first && typeof first === 'object'
            ? `${first.reason ?? '低置信度事件'}${first.seq !== undefined ? `（#${first.seq}）` : ''}`
            : String(first)
      ElMessage.warning(`已生成脚本，但有 ${warnings.length} 条提示：${text}`)
    }
    const scriptId = result.script?.id ?? result.script_id ?? result.id
    convertOpen.value = false
    if (scriptId) {
      ElMessage.success('已生成脚本，正在打开编辑器')
      await router.push(`/scripts/${scriptId}`)
    } else {
      ElMessage.success('已生成脚本，请到脚本列表查看')
      await router.push('/scripts')
    }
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
      await recordingQuery.refetch()
      await eventsQuery.refetch()
    },
  })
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

  <div v-else class="page">
    <PageHead
      :title="recording.name || recording.id"
      :subtitle="`${recording.id} · ${recording.serial || '—'}`"
      @back="router.push('/recorder')"
    >
      <template #back><el-icon><ArrowLeft /></el-icon></template>
      <template #title-extra>
        <StatusTag :tone="statusMeta.tone">{{ statusMeta.label }}</StatusTag>
        <StatusTag :tone="modeMeta.tone">{{ modeMeta.label }}</StatusTag>
      </template>
      <template #actions>
        <el-button v-if="isRecording" :icon="VideoPause" :loading="pauseMutation.isPending.value" @click="pauseRecording">
          暂停
        </el-button>
        <el-button v-if="isPaused" :icon="VideoPlay" :loading="resumeMutation.isPending.value" @click="resumeRecording">
          继续
        </el-button>
        <el-button
          v-if="isLive"
          type="danger"
          :icon="SwitchButton"
          :loading="stopMutation.isPending.value"
          @click="stopRecording"
        >
          停止
        </el-button>
        <el-button v-if="isStopped && recording.script_id" type="primary" :icon="Document" @click="openScript">
          打开脚本
        </el-button>
        <el-button
          v-if="isStopped"
          :type="recording.script_id ? 'default' : 'primary'"
          :icon="Document"
          @click="primaryConvert"
        >
          {{ convertLabel }}
        </el-button>
        <el-button v-if="isStopped" type="danger" plain :icon="Delete" @click="removeRecording">删除</el-button>
      </template>
    </PageHead>

    <div v-if="isLive" class="recording-livebar">
      <span :class="['dot', { 'live-pulse': isRecording }]" />
      <StatusTag :tone="statusMeta.tone">{{ statusMeta.label }}</StatusTag>
      <span class="hint">已记录 <b>{{ eventCount }}</b> 个事件</span>
      <span class="spacer" />
      <span v-if="liveHint" class="hint">{{ liveHint }}</span>
      <StatusTag :tone="recordingWs.connected.value ? 'green' : 'amber'" dot>
        {{ recordingWs.connected.value ? '实时' : '轮询' }}
      </StatusTag>
    </div>

    <Notice v-if="captureError" severity="danger" title="触摸采集中断">
      <div class="row wrap">
        <span>{{ captureError }}</span>
        <span class="hint">
          {{ isLive ? '请使用页头「停止」后重新创建。' : '该录制可能不完整，建议重新创建。' }}
        </span>
      </div>
    </Notice>

    <Notice
      v-if="eventsQuery.isError.value && !recordingWs.connected.value"
      severity="danger"
      title="事件加载失败"
      style="margin: 0"
    >
      <div class="row wrap">
        <span>{{ describeApiError(eventsQuery.error.value) }}</span>
        <el-button size="small" @click="refreshAll">重试</el-button>
      </div>
    </Notice>

    <RecordingSummaryCard
      :recording="recording"
      :events="events"
      :scripts="generatedScripts"
      :device-label="deviceLabel"
      :video-meta="videoMeta"
      @open-script="openScriptById"
    />

    <div class="recording-main">
      <RecordingPlayback
        ref="playbackRef"
        class="recording-main-playback"
        :recording="recording"
        :events="events"
        :selected-seq="selectedSeq"
        @select-event="selectEvent"
        @delete-video="removeVideo"
      />

      <RecordingStepsPanel
        v-model:selected-seqs="selectedStepSeqs"
        class="recording-main-steps"
        :events="events"
        :event-count="eventCount"
        :selected-seq="selectedSeq"
        @select="selectEvent"
        @generate="openConvertFromSelection"
        @delete-selected="bulkDeleteEvents"
      />

      <section class="card recording-node-detail">
        <div class="card-head">
          <h2>步骤详情</h2>
          <span v-if="selectedEvent" class="hint">
            #{{ selectedEvent.seq }} · {{ formatDateTime(selectedEvent.created_at) }}
          </span>
        </div>

        <template v-if="selectedEvent">
          <div class="node-shot">
            <el-image
              v-if="eventScreenshotUrl(selectedEvent)"
              :src="eventScreenshotUrl(selectedEvent) ?? ''"
              :preview-src-list="[eventScreenshotUrl(selectedEvent) ?? '']"
              fit="contain"
              class="node-shot-image"
              preview-teleported
            />
            <div v-else class="node-shot-empty">
              <strong>{{
                eventScreenshotError(selectedEvent)
                  ? '截图失败'
                  : isLive
                    ? '截图生成中'
                    : '暂无截图'
              }}</strong>
              <span>{{
                eventScreenshotError(selectedEvent) ||
                (isLive
                  ? '事件已记录，截图会在后台生成；停止录制后仍可查看。'
                  : '这条录制没有该节点的截图（旧录制或截图未开启）。')
              }}</span>
            </div>
          </div>

          <div class="node-detail-grid">
            <div class="kv">
              <span>类型</span>
              <strong>
                <StatusTag :tone="recordingKindMeta(selectedEvent.kind).tone">
                  {{ recordingKindMeta(selectedEvent.kind).label }}
                </StatusTag>
              </strong>
            </div>
            <div class="kv">
              <span>置信度</span>
              <strong>
                <StatusTag :tone="confidenceMeta(selectedEvent.confidence).tone">
                  {{ confidenceMeta(selectedEvent.confidence).label }}
                </StatusTag>
              </strong>
            </div>
            <div class="kv">
              <span>目标</span>
              <strong class="code-text">{{ eventTargetText(selectedEvent) }}</strong>
            </div>
            <div class="kv">
              <span>坐标</span>
              <strong class="code-text">{{ eventCoordText(selectedEvent) }}</strong>
            </div>
            <div class="kv">
              <span>时间</span>
              <strong>{{ formatTime(selectedEvent.created_at) }}</strong>
            </div>
            <div class="kv">
              <span>时长</span>
              <strong>{{ eventDurationText(selectedEvent) || '—' }}</strong>
            </div>
          </div>

          <div v-if="String(selectedEvent.payload.confidence_reason ?? '')" class="node-reason">
            归因：{{ selectedEvent.payload.confidence_reason }}
          </div>

          <div class="node-detail-actions">
            <el-button size="small" :disabled="selectedIndex <= 0" @click="moveEventSelection(-1)">
              上一个
            </el-button>
            <el-button
              size="small"
              :disabled="selectedIndex < 0 || selectedIndex >= events.length - 1"
              @click="moveEventSelection(1)"
            >
              下一个
            </el-button>
            <el-button size="small" @click="selectEvent(selectedEvent.seq)">在视频中定位</el-button>
            <span class="spacer" />
            <el-button
              size="small"
              type="danger"
              :icon="Delete"
              @click="removeEvent(selectedEvent.seq)"
            >
              删除步骤
            </el-button>
          </div>
        </template>

        <el-empty v-else description="点击步骤查看截图与定位" :image-size="72" />
      </section>
    </div>

    <ConvertToScriptDialog
      v-model:open="convertOpen"
      :recording-name="recording.name || '录制'"
      :event-count="eventCount"
      :events="events"
      :selected-events="selectedEvents"
      :has-existing-script="hasGeneratedScript"
      :pending="convertMutation.isPending.value"
      :initial-scope="convertInitialScope"
      @submit="handleConvert"
    />
  </div>
</template>

<style scoped>
.recording-main {
  display: grid;
  grid-template-columns: minmax(0, 1.45fr) minmax(340px, 0.85fr) minmax(300px, 0.7fr);
  grid-template-rows: 640px;
  gap: 10px;
  align-items: stretch;
}

.recording-main-steps {
  max-height: 640px;
}

.recording-main > * {
  min-width: 0;
  min-height: 0;
}

.recording-main-playback,
.recording-main-steps {
  min-width: 0;
}

.recording-node-detail {
  min-width: 0;
  max-height: 640px;
  overflow: auto;
}

.node-shot {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 220px;
  max-height: 320px;
  margin-bottom: 8px;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: #0a0c10;
}

.node-shot-image {
  width: 100%;
  max-height: 320px;
}

.node-shot-image :deep(img) {
  max-height: 320px;
  object-fit: contain;
}

.node-shot-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  padding: 28px 16px;
  color: var(--muted-2);
  text-align: center;
}

.node-shot-empty strong {
  color: var(--muted);
  font-size: 11px;
}

.node-shot-empty span {
  max-width: 30ch;
  font-size: 9.5px;
  line-height: 1.5;
}

.node-detail-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 7px 10px;
}

.node-detail-grid .kv {
  min-width: 0;
}

.node-detail-grid .kv strong {
  overflow-wrap: anywhere;
  font-size: 10.5px;
}

.node-reason {
  margin-top: 7px;
  padding: 6px 8px;
  border-radius: 5px;
  background: var(--surface-2);
  color: var(--muted);
  font-size: 9.5px;
  line-height: 1.5;
}

.node-detail-actions {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  margin-top: 9px;
}

@media (max-width: 1499px) {
  .recording-main {
    grid-template-columns: minmax(0, 1fr) minmax(320px, 0.85fr);
    grid-template-rows: 640px auto;
  }

  .recording-node-detail {
    grid-column: 1 / -1;
  }
}

@media (max-width: 1099px) {
  .recording-main {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: none;
  }

  .recording-node-detail {
    grid-column: auto;
  }
}

.recording-livebar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 11px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--red-soft);
  color: var(--red);
  font-size: 11px;
}

.recording-livebar .dot {
  width: 7px;
  height: 7px;
  background: var(--red);
  box-shadow: 0 0 0 3px var(--red-soft);
}

.recording-livebar .live-pulse {
  animation: recording-live-pulse 1.2s ease-in-out infinite;
}

.recording-livebar .hint {
  color: var(--muted);
}

.recording-livebar b {
  color: var(--ink);
}

.recording-livebar .spacer {
  flex: 1;
}

@keyframes recording-live-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.35;
  }
}
</style>
