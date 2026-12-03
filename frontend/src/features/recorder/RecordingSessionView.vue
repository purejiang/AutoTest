<script setup lang="ts">
// 录制中会话态（/recorder/:id 且 status=recording/paused 时整页替换详情）：
// 实时镜像 + REC 计时 + 事件流 + 暂停/继续/停止 + 标记自定义节点。
// 镜像与手势 composable 只从 features/mirror 只读复用，不改 console/mirror。
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import type { Recording, RecordingEvent } from '@/types/api'
import { useElapsedClock } from '@/composables/useElapsedClock'
import { formatElapsedClock, recordingModeMeta, recordingStatusMeta } from '@/lib/format'
import Notice from '@/components/Notice.vue'
import SignalIcon from '@/components/SignalIcon.vue'
import StatusTag from '@/components/StatusTag.vue'

import CustomNodeDialog from './CustomNodeDialog.vue'
import { useMirrorSession } from '@/features/mirror/composables/useMirrorSession'
import { usePointerGestures } from '@/features/mirror/composables/usePointerGestures'
import MirrorStatusLine from '@/features/mirror/components/MirrorStatusLine.vue'
import MirrorStatusOverlay from '@/features/mirror/components/MirrorStatusOverlay.vue'
import { mergeSessionTimeline, type CustomNodeDraft } from './lib/customNodes'
import { eventCoordText, eventTargetText, recordingKindMeta } from './lib/eventDisplay'
import { eventOffsetMs, formatOffsetClock } from './lib/timelineLink'
import { videoFallbackNotice } from './lib/recordingState'
import '@/features/mirror/mirror.css'

const props = withDefaults(
  defineProps<{
    recording: Recording
    events: RecordingEvent[]
    eventCount: number
    wsConnected?: boolean
    liveHint?: string
    customNodes?: CustomNodeDraft[]
    pausePending?: boolean
    resumePending?: boolean
    stopPending?: boolean
    captureError?: string
  }>(),
  {
    wsConnected: false,
    liveHint: '',
    customNodes: () => [],
    pausePending: false,
    resumePending: false,
    stopPending: false,
    captureError: '',
  },
)

const emit = defineEmits<{
  back: []
  pause: []
  resume: []
  stop: []
  'add-custom-node': [draft: CustomNodeDraft]
}>()

const isRecording = computed(() => props.recording.status === 'recording')
const isPaused = computed(() => props.recording.status === 'paused')
const isPhysical = computed(() => props.recording.mode === 'physical')
const statusMeta = computed(() => recordingStatusMeta(props.recording.status))
const modeMeta = computed(() => recordingModeMeta(props.recording.mode))
const fallbackNotice = computed(() => videoFallbackNotice(props.recording))

const elapsed = useElapsedClock({
  startedAt: computed(() => props.recording.started_at),
  running: isRecording,
})
const elapsedText = elapsed.text
const elapsedMs = elapsed.elapsed

const items = computed(() => mergeSessionTimeline(props.events, props.customNodes))
const lastEventSeq = computed(() => (props.events.length > 0 ? props.events[props.events.length - 1]!.seq : null))
const customCount = computed(() => props.customNodes.length)

function eventTimeText(event: RecordingEvent): string {
  const offset = eventOffsetMs(event.created_at, props.recording.started_at)
  return offset === null ? '—' : formatOffsetClock(offset)
}

function eventTitle(event: RecordingEvent): string {
  const payload = (event.payload ?? {}) as RecordingEvent['payload']
  const text = typeof payload.text === 'string' ? payload.text : ''
  if (text) return `输入「${text}」`
  const target = eventTargetText(event)
  if (target !== '—') return target
  const coord = eventCoordText(event)
  return coord === '—' ? event.kind : coord
}

// ---------------------------------------------------------------- 实时镜像
const canvasRef = ref<HTMLCanvasElement | null>(null)
const mirror = useMirrorSession({
  serial: computed(() => props.recording.serial),
  canvasRef,
})
const mirrorError = ref<string | null>(null)
const interactive = computed(
  () => !isPhysical.value && isRecording.value && mirror.status.value === 'streaming',
)
const gestures = usePointerGestures({
  serial: computed(() => props.recording.serial),
  canvasRef,
  enabled: interactive,
  wsTouch: mirror.sendTouch,
  onError: (message) => {
    mirrorError.value = message
  },
})

const streaming = computed(() => mirror.status.value === 'streaming')
const resolutionText = computed(() => {
  const hello = mirror.hello.value
  if (!hello?.width || !hello?.height) return '—'
  return `${hello.width}×${hello.height}`
})
const mirrorHint = computed(() => {
  if (isPaused.value) return '录制已暂停：不会追加事件；继续后从当前画面接着录。'
  if (isPhysical.value) return '真机录制：直接在手机上操作，事件会自动记录；这里只做只读预览。'
  return '在镜像中操作设备，事件会自动记录到右侧；停止后自动保存为草稿。'
})

function handlePointerDown(event: PointerEvent): void {
  gestures.handlers.onPointerDown(event)
}
function handlePointerMove(event: PointerEvent): void {
  gestures.handlers.onPointerMove(event)
}
function handlePointerUp(event: PointerEvent): void {
  gestures.handlers.onPointerUp(event)
}
function handlePointerCancel(event: PointerEvent): void {
  gestures.handlers.onPointerCancel(event)
}
function handleWindowPointerEnd(event: PointerEvent): void {
  if (event.type === 'pointercancel') handlePointerCancel(event)
  else handlePointerUp(event)
}
function handlePointerRawUpdate(event: Event): void {
  gestures.handlers.onPointerRawUpdate(event as PointerEvent)
}

watch(canvasRef, (canvas, previous) => {
  previous?.removeEventListener('pointerrawupdate', handlePointerRawUpdate)
  canvas?.addEventListener('pointerrawupdate', handlePointerRawUpdate, { passive: true })
})

onMounted(() => {
  window.addEventListener('pointerup', handleWindowPointerEnd, true)
  window.addEventListener('pointercancel', handleWindowPointerEnd, true)
})

onBeforeUnmount(() => {
  window.removeEventListener('pointerup', handleWindowPointerEnd, true)
  window.removeEventListener('pointercancel', handleWindowPointerEnd, true)
  canvasRef.value?.removeEventListener('pointerrawupdate', handlePointerRawUpdate)
})

// ---------------------------------------------------------------- 事件流滚动
const listRef = ref<HTMLElement | null>(null)
watch(
  () => items.value.length,
  async () => {
    await nextTick()
    const container = listRef.value
    if (container) container.scrollTop = container.scrollHeight
  },
  { immediate: true },
)

// ---------------------------------------------------------------- 标记节点
const markOpen = ref(false)
function openMark(): void {
  markOpen.value = true
}
function addCustomNode(draft: CustomNodeDraft): void {
  emit('add-custom-node', { ...draft, anchorSeq: draft.anchorSeq ?? lastEventSeq.value })
}
</script>

<template>
  <div class="recording-session page-fill">
    <header class="session-head">
      <button type="button" class="session-back" aria-label="返回录制列表" @click="emit('back')">
        <SignalIcon name="arrow-left" :size="15" />
      </button>
      <span class="rec-dot" :class="{ paused: isPaused }" aria-hidden="true" />
      <StatusTag :tone="statusMeta.tone">{{ statusMeta.label }}</StatusTag>
      <strong class="session-name" :title="recording.name || recording.id">
        {{ recording.name || recording.id }}
      </strong>
      <span class="session-device">{{ modeMeta.label }} · {{ recording.serial || '—' }}</span>
      <span class="spacer" />
      <span class="session-clock mono">{{ elapsedText }}</span>
      <span class="session-count"><b>{{ eventCount }}</b> 事件</span>
      <el-button v-if="isRecording" size="small" :loading="pausePending" @click="emit('pause')">
        <SignalIcon name="pause" :size="13" />
        暂停
      </el-button>
      <el-button v-else size="small" :loading="resumePending" @click="emit('resume')">
        <SignalIcon name="play" :size="13" />
        继续
      </el-button>
      <el-button size="small" type="danger" :loading="stopPending" @click="emit('stop')">
        <SignalIcon name="stop" :size="13" />
        停止
      </el-button>
    </header>

    <div class="session-meta">
      <span :class="['rec-chip', { paused: isPaused }]">
        <span class="rec-chip-dot" />
        {{ isPaused ? 'PAUSED' : 'REC' }}
      </span>
      <span class="mono">{{ resolutionText }}</span>
      <span v-if="mirror.hello.value?.codec" class="mono">{{ mirror.hello.value.codec }}</span>
      <span v-if="mirror.stats.value.serverFps !== undefined && streaming" class="mono">
        {{ mirror.stats.value.serverFps }} fps
      </span>
      <span class="spacer" />
      <span v-if="liveHint" class="hint">{{ liveHint }}</span>
      <StatusTag :tone="wsConnected ? 'green' : 'amber'" dot>{{ wsConnected ? '实时' : '轮询' }}</StatusTag>
      <span class="mono">{{ recording.serial }}</span>
    </div>

    <Notice v-if="captureError" severity="danger" title="触摸采集中断">
      {{ captureError }}（录制可能不完整，建议停止后重新创建。）
    </Notice>
    <Notice
      v-else-if="fallbackNotice && fallbackNotice.severity !== 'info' && recording.status === 'recording'"
      :severity="fallbackNotice.severity"
      :title="fallbackNotice.title"
      variant="compact"
    >
      {{ fallbackNotice.description }}
    </Notice>

    <div class="session-body">
      <section class="session-stage-wrap" aria-label="实时镜像">
        <div class="session-stage">
          <canvas
            ref="canvasRef"
            class="mirror-canvas session-canvas"
            :class="{ 'is-readonly': isPhysical || isPaused }"
            @pointerdown="handlePointerDown"
            @pointermove="handlePointerMove"
            @pointerup="handlePointerUp"
            @pointercancel="handlePointerCancel"
          />
          <div v-if="streaming" class="session-hud session-hud-left">
            <span :class="['rec-dot', { paused: isPaused }]" aria-hidden="true" />
            {{ resolutionText }}
            <template v-if="mirror.hello.value?.maxFps"> · {{ mirror.hello.value.maxFps }} fps</template>
          </div>
          <div v-if="streaming" class="session-hud session-hud-right">
            <span class="dot" :class="streaming ? 'live' : 'offline'" />
            {{ recording.serial }}
          </div>
          <MirrorStatusOverlay
            :status="mirror.status.value"
            :error="mirror.error.value"
            :hello="mirror.hello.value"
            :has-frame="mirror.stats.value.decoded > 0"
            @start="mirror.startMirror()"
            @retry="mirror.reconnect()"
          />
        </div>
        <div class="session-stage-foot">
          <span class="hint">{{ mirrorHint }}</span>
          <span class="spacer" />
          <StatusTag :tone="streaming ? 'green' : 'gray'" dot>
            {{ streaming ? '镜像中' : '镜像未连接' }}
          </StatusTag>
        </div>
        <MirrorStatusLine :session="mirror" />
        <div v-if="mirrorError || mirror.error.value" class="inline-error session-error" role="alert">
          {{ mirrorError ?? mirror.error.value }}
        </div>
        <div v-if="mirrorError && !isPhysical" class="session-stage-note">可继续操作设备；事件记录与镜像连接互不影响。</div>
      </section>

      <aside class="session-events card" aria-label="捕获的事件">
        <div class="card-head">
          <h2>
            捕获的事件
            <span class="tag blue">{{ eventCount }}</span>
          </h2>
          <span class="spacer" />
          <el-button size="small" text @click="openMark">
            <SignalIcon name="plus" :size="13" />
            标记节点
          </el-button>
        </div>
        <div ref="listRef" class="session-event-list">
          <template v-for="(item, index) in items" :key="item.kind === 'event' ? `e${item.event.seq}` : item.draft.id">
            <div v-if="item.kind === 'event'" class="session-event-row">
              <span class="mono session-event-time">{{ eventTimeText(item.event) }}</span>
              <StatusTag :tone="recordingKindMeta(item.event.kind || '').tone">
                {{ recordingKindMeta(item.event.kind || '').label.split(' ')[0] }}
              </StatusTag>
              <span class="session-event-title" :title="eventTitle(item.event)">
                {{ eventTitle(item.event) }}
              </span>
            </div>
            <div v-else class="session-event-row is-custom">
              <span class="mono session-event-time">#{{ index + 1 }}</span>
              <StatusTag tone="violet">CUSTOM</StatusTag>
              <span class="session-event-title" :title="item.draft.name">
                {{ item.draft.name }}
                <small v-if="item.draft.target">{{ item.draft.target }}</small>
              </span>
            </div>
          </template>
          <div v-if="items.length === 0" class="session-event-empty">
            等待第 1 个事件…在设备上操作后会自动记录。
          </div>
        </div>
        <div class="session-event-foot">
          <span class="hint">
            停止后自动保存为草稿<template v-if="customCount > 0"> · 已标记 {{ customCount }} 个自定义节点</template>
          </span>
          <span class="spacer" />
          <span class="hint mono">{{ formatElapsedClock(elapsedMs) }}</span>
        </div>
      </aside>
    </div>

    <CustomNodeDialog v-model:open="markOpen" :anchor-seq="lastEventSeq" @add="addCustomNode" />
  </div>
</template>

<style scoped>
/* 舞台/HUD 与镜像台一致始终深色（承载设备画面），这里的固定深色值不随主题切换；
   其余面板/文字一律用 token。 */
.recording-session {
  gap: 8px;
}

.session-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  flex-wrap: wrap;
  padding: 7px 11px;
  border: 1px solid var(--line);
  border-radius: var(--r-lg);
  background: var(--panel);
}

.session-back {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}

.session-back:hover {
  background: var(--panel-2);
  color: var(--ink);
}

.rec-dot {
  width: 8px;
  height: 8px;
  flex: none;
  border-radius: 50%;
  background: var(--fail);
  box-shadow: 0 0 0 3px var(--fail-soft);
  animation: rec-pulse 1.2s ease-in-out infinite;
}

.rec-dot.paused {
  background: var(--warn);
  box-shadow: 0 0 0 3px var(--warn-soft);
  animation: none;
}

@keyframes rec-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.35;
  }
}

.session-name {
  max-width: 300px;
  overflow: hidden;
  color: var(--ink);
  font-size: 13px;
  font-weight: 650;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.session-device {
  overflow: hidden;
  color: var(--muted);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.session-head .spacer {
  flex: 1;
}

.session-clock {
  color: var(--ink);
  font-size: 19px;
  font-variant-numeric: tabular-nums;
  font-weight: 650;
  letter-spacing: 0.5px;
}

.session-count {
  color: var(--muted);
  font-size: 11px;
  white-space: nowrap;
}

.session-count b {
  color: var(--ink);
  font-family: var(--mono);
}

.session-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  flex-wrap: wrap;
  padding: 0 2px;
  color: var(--muted-2);
  font-size: 10.5px;
}

.session-meta .mono {
  font-variant-numeric: tabular-nums;
}

.session-meta .spacer {
  flex: 1;
}

.rec-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 18px;
  padding: 0 7px;
  border: 1px solid var(--fail-soft);
  border-radius: 999px;
  background: var(--fail-soft);
  color: var(--fail);
  font-family: var(--mono);
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.08em;
}

.rec-chip.paused {
  border-color: var(--warn-soft);
  background: var(--warn-soft);
  color: var(--warn);
}

.rec-chip-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
  animation: rec-pulse 1.2s ease-in-out infinite;
}

.rec-chip.paused .rec-chip-dot {
  animation: none;
}

.session-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(280px, 320px);
  gap: 8px;
  flex: 1;
  min-height: 0;
}

.session-stage-wrap {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  border: 1px solid #232b36;
  border-radius: var(--r-lg);
  background: var(--stage);
}

.session-stage {
  position: relative;
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  min-height: 0;
  overflow: hidden;
  background: radial-gradient(ellipse at 50% 18%, rgba(61, 78, 101, 0.2), transparent 60%), var(--stage);
}

.session-canvas {
  max-width: 100%;
  max-width: 100%;
  max-height: 100%;
}

.session-canvas.is-readonly {
  cursor: default;
}

.session-hud {
  position: absolute;
  top: 9px;
  z-index: 4;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  padding: 0 9px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 12px;
  background: rgba(10, 14, 20, 0.92);
  color: #f8fafc;
  font-family: var(--mono);
  font-size: 10.5px;
  pointer-events: none;
}

.session-hud-left {
  left: 9px;
}

.session-hud-right {
  right: 9px;
  max-width: 46%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.session-stage-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  flex-wrap: wrap;
  padding: 5px 10px;
  border-top: 1px solid rgba(148, 163, 184, 0.16);
  background: var(--stage);
}

.session-stage-foot .hint {
  color: #8b9bb4;
}

.session-stage .mirror-placeholder,
.session-stage :deep(.mirror-placeholder) {
  position: absolute;
  inset: 0;
}

.session-stage :deep(.mirror-statusline) {
  flex: none;
  padding: 0 10px;
  border-top: 1px solid rgba(148, 163, 184, 0.12);
  background: var(--stage);
  color: #8b9bb4;
}

.session-error {
  flex: none;
  padding: 3px 10px 6px;
  background: var(--stage);
}

.session-stage-note {
  flex: none;
  padding: 0 10px 6px;
  background: var(--stage);
  color: #8b9bb4;
  font-size: 10px;
}

.session-events {
  display: flex;
  min-height: 0;
  flex-direction: column;
}

.session-event-list {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.session-event-row {
  display: grid;
  grid-template-columns: 58px 52px minmax(0, 1fr);
  align-items: start;
  gap: 6px;
  padding: 5px 9px;
  border-bottom: 1px solid var(--line-soft);
}

.session-event-row.is-custom {
  border-left: 2px solid var(--accent);
  background: var(--accent-soft);
}

.session-event-time {
  color: var(--muted-2);
  font-size: 9.5px;
  padding-top: 1px;
}

.session-event-title {
  min-width: 0;
  overflow: hidden;
  color: var(--ink);
  font-size: 11px;
  line-height: 1.45;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.session-event-title small {
  margin-left: 4px;
  color: var(--muted);
  font-family: var(--mono);
  font-size: 9.5px;
}

.session-event-empty {
  padding: 18px 12px;
  color: var(--muted-2);
  font-size: 11px;
  line-height: 1.6;
  text-align: center;
}

.session-event-foot {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
  padding: 5px 9px;
  border-top: 1px solid var(--line-soft);
  background: var(--panel-2);
}

.session-event-foot .spacer {
  flex: 1;
}

@media (max-width: 1100px) {
  .session-body {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(260px, 1fr) 220px;
  }
}
</style>