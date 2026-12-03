<script setup lang="ts">
// 会话态数据容器：负责 recording / 实时事件（WS + 轮询兜底）/ 暂停继续停止 / 自定义节点暂存，
// 视图交给 RecordingSessionView。状态变成 stopped 后由上层 RecorderMasterDetail 切回详情。
import { ElMessage, ElMessageBox } from 'element-plus'
import { computed } from 'vue'

import {
  usePauseRecording,
  useRecording,
  useRecordingEvents,
  useResumeRecording,
  useStopRecording,
} from '@/api/recordings'
import { useRecordingEventsWs } from '@/api/useRecordingEventsWs'
import type { RecordingEvent } from '@/types/api'
import type { CustomNodeDraft } from './lib/customNodes'
import {
  addCustomNodeDraft,
  getCustomNodeDrafts,
} from './lib/customNodeDraftStore'

import RecordingSessionView from './RecordingSessionView.vue'

const MAX_EVENTS = 1000

const props = defineProps<{ recordingId: string }>()
const emit = defineEmits<{ back: [] }>()

const id = computed(() => props.recordingId)
const recordingQuery = useRecording(id)
const recording = computed(() => recordingQuery.data.value)
const isLive = computed(
  () => recording.value?.status === 'recording' || recording.value?.status === 'paused',
)

const recordingWs = useRecordingEventsWs(id, { enabled: isLive, maxEvents: MAX_EVENTS })
const eventsQuery = useRecordingEvents(id, {
  limit: MAX_EVENTS,
  refetchInterval: computed(() => (isLive.value && !recordingWs.connected.value ? 4000 : false)),
})
const pauseMutation = usePauseRecording(id)
const resumeMutation = useResumeRecording(id)
const stopMutation = useStopRecording(id)

// 标记的自定义节点按 recording id 暂存在前端内存里，停止后的详情面板继续读取。
const customNodes = computed<CustomNodeDraft[]>(() => getCustomNodeDrafts(id.value))

const events = computed<RecordingEvent[]>(() => {
  const merged = new Map<number, RecordingEvent>()
  for (const event of eventsQuery.data.value?.items ?? []) merged.set(event.seq, event)
  for (const event of recordingWs.events.value) merged.set(event.seq, event)
  const ordered = [...merged.values()].sort((a, b) => a.seq - b.seq)
  return ordered.length > MAX_EVENTS ? ordered.slice(ordered.length - MAX_EVENTS) : ordered
})
const eventCount = computed(() => Math.max(recording.value?.event_count ?? 0, events.value.length))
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

function addCustomNode(draft: CustomNodeDraft): void {
  addCustomNodeDraft(id.value, draft)
  ElMessage.success(`已标记自定义节点「${draft.name}」`)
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

</script>

<template>
  <RecordingSessionView
    v-if="recording"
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
    @back="emit('back')"
    @pause="pauseRecording"
    @resume="resumeRecording"
    @stop="stopRecording"
    @add-custom-node="addCustomNode"
  />
  <div v-else class="session-loading">
    <el-skeleton :rows="8" animated />
  </div>
</template>

<style scoped>
.session-loading {
  padding: 24px;
}
</style>