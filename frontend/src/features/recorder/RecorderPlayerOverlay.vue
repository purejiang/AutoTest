<script setup lang="ts">
// 全屏回放浮层：详情页点「回放」打开；内部复用 RecordingPlayback（真实视频/坐标示意图），
// 进度、倍速、选中事件与详情页时间轴双向同步。
import { onBeforeUnmount, onMounted, ref } from 'vue'

import type { Recording, RecordingEvent } from '@/types/api'
import SignalIcon from '@/components/SignalIcon.vue'

import RecordingPlayback from './RecordingPlayback.vue'
import { parseRecordingVideoMeta } from './lib/recordingVideo'
import { recordingResolution } from './lib/recordingState'
import type { PlaybackRate } from './lib/timelineLink'

const props = withDefaults(
  defineProps<{
    recording: Recording
    events: RecordingEvent[]
    contentMs?: number
    speed?: PlaybackRate
    playing?: boolean
    selectedSeq?: number | null
  }>(),
  { contentMs: 0, speed: 1, playing: true, selectedSeq: null },
)

const emit = defineEmits<{
  close: []
  'update:contentMs': [value: number]
  'update:playing': [value: boolean]
  'select-event': [seq: number]
}>()

const rootRef = ref<HTMLElement | null>(null)
const meta = parseRecordingVideoMeta(props.recording)
const resolution = recordingResolution(props.recording)
const segmentCount = meta?.segments.length ?? 0

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    emit('close')
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  rootRef.value?.focus()
})

onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))

defineExpose({ close: () => emit('close') })
</script>

<template>
  <div
    ref="rootRef"
    class="rec-player"
    role="dialog"
    aria-modal="true"
    aria-label="录制回放"
    tabindex="-1"
  >
    <header class="rp-head">
      <span class="rp-title">录制回放</span>
      <span class="mono rp-meta">
        {{ recording.name || recording.id }}
        <template v-if="resolution !== '—'"> · {{ resolution }}</template>
        <template v-if="segmentCount > 0"> · {{ segmentCount }} 段</template>
      </span>
      <span class="spacer" />
      <button type="button" class="rp-close" aria-label="关闭回放" title="关闭（Esc）" @click="emit('close')">
        <SignalIcon name="x" :size="16" />
      </button>
    </header>

    <div class="rp-body">
      <RecordingPlayback
        :recording="recording"
        :events="events"
        :content-ms="contentMs"
        :speed="speed"
        :playing="playing"
        :selected-seq="selectedSeq"
        @update:content-ms="emit('update:contentMs', $event)"
        @update:playing="emit('update:playing', $event)"
        @select-event="emit('select-event', $event)"
      />
    </div>
  </div>
</template>

<style scoped>
.rec-player {
  position: fixed;
  inset: 0;
  z-index: 70;
  display: flex;
  flex-direction: column;
  background: var(--stage);
  outline: none;
}

.rp-head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
  height: 44px;
  padding: 0 14px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.16);
  background: rgba(10, 12, 16, 0.94);
}

.rp-title {
  color: #f8fafc;
  font-size: 12.5px;
  font-weight: 600;
}

.rp-meta {
  overflow: hidden;
  color: #8b9bb4;
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rp-head .spacer {
  flex: 1;
}

.rp-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: #b3bdcb;
  cursor: pointer;
}

.rp-close:hover {
  background: rgba(255, 255, 255, 0.08);
  color: #f8fafc;
}

.rp-body {
  display: flex;
  flex: 1;
  min-height: 0;
  padding: 12px 14px 14px;
}

.rp-body :deep(.recording-player) {
  flex: 1;
  border: 1px solid rgba(148, 163, 184, 0.16);
  border-radius: 10px;
  overflow: hidden;
  background: #000;
}

.rp-body :deep(.player-controls),
.rp-body :deep(.player-foot) {
  border-color: rgba(148, 163, 184, 0.16);
  background: rgba(10, 12, 16, 0.96);
}

.rp-body :deep(.player-time) {
  color: #f8fafc;
}

.rp-body :deep(.player-btn) {
  color: #b3bdcb;
}

.rp-body :deep(.player-btn:hover:not(:disabled)) {
  border-color: rgba(148, 163, 184, 0.24);
  background: rgba(255, 255, 255, 0.06);
  color: #f8fafc;
}

/* 播放器舞台始终深色（承载设备画面），固定色值不随主题切换。 */
</style>