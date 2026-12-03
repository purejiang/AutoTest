<script setup lang="ts">
// 录制中会话态（/recorder/:id 且 status=recording/paused 时整页接管）：
// 对齐 mockup recorder-session：全屏舞台（实时镜像 + HUD）+ 右侧捕获事件面板 +
// 顶栏 REC 计时 / 事件数 / 暂停 / 停止；「标记节点」把检查点暂存为自定义节点。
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
import MirrorStatusOverlay from '@/features/mirror/components/MirrorStatusOverlay.vue'
import { mergeSessionTimeline, type CustomNodeDraft } from './lib/customNodes'
import { eventKindTag, recordingEventDescription } from './lib/eventDisplay'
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
const currentRowIndex = computed(() => items.value.length - 1)

function eventTimeText(event: RecordingEvent): string {
  const offset = eventOffsetMs(event.created_at, props.recording.started_at)
  return offset === null ? '—' : formatOffsetClock(offset)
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
  if (isPhysical.value) return '真机录制：直接在手机上操作，事件会自动记录。'
  return '在镜像中操作设备，事件会自动记录到右侧；标记可生成自定义节点。'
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
function handleWindowBlur(): void {
  gestures.abortGesture()
}

watch(canvasRef, (canvas, previous) => {
  previous?.removeEventListener('pointerrawupdate', handlePointerRawUpdate)
  canvas?.addEventListener('pointerrawupdate', handlePointerRawUpdate, { passive: true })
})

onMounted(() => {
  window.addEventListener('pointerup', handleWindowPointerEnd, true)
  window.addEventListener('pointercancel', handleWindowPointerEnd, true)
  window.addEventListener('blur', handleWindowBlur)
})

onBeforeUnmount(() => {
  window.removeEventListener('pointerup', handleWindowPointerEnd, true)
  window.removeEventListener('pointercancel', handleWindowPointerEnd, true)
  window.removeEventListener('blur', handleWindowBlur)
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
  <div class="recording-session" :class="{ 'is-paused': isPaused }">
    <header class="rs-head">
      <button type="button" class="rs-back" aria-label="返回录制列表" title="返回列表" @click="emit('back')">
        <SignalIcon name="arrow-left" :size="15" />
      </button>
      <span class="rs-live">
        <span class="rs-dot" />
        {{ isPaused ? '已暂停' : '录制中' }}
      </span>
      <strong class="rs-name" :title="recording.name || recording.id">{{ recording.name || recording.id }}</strong>
      <StatusTag :tone="statusMeta.tone">{{ statusMeta.label }}</StatusTag>
      <span class="rs-meta">{{ modeMeta.label }} · {{ recording.serial || '—' }}</span>
      <span class="spacer" />
      <span class="rs-timer">{{ elapsedText }}</span>
      <span class="rs-count">{{ eventCount }} 事件</span>
      <el-button v-if="isRecording" size="small" :loading="pausePending" @click="emit('pause')">
        <SignalIcon name="pause" :size="12" />
        暂停
      </el-button>
      <el-button v-else size="small" :loading="resumePending" @click="emit('resume')">
        <SignalIcon name="play" :size="12" />
        继续
      </el-button>
      <el-button size="small" type="danger" :loading="stopPending" @click="emit('stop')">
        <SignalIcon name="stop" :size="12" />
        停止
      </el-button>
    </header>

    <div class="rs-body">
      <section class="rs-stage" aria-label="实时镜像">
        <div class="rs-hud">
          <span class="rs-rec"><i />{{ isPaused ? 'PAUSED' : 'REC' }}</span>
          <span>{{ resolutionText }}</span>
          <template v-if="mirror.hello.value?.maxFps">
            <span>· {{ mirror.hello.value.maxFps }} fps</span>
          </template>
          <template v-if="mirror.stats.value.serverFps !== undefined && streaming">
            <span>· 实际 {{ mirror.stats.value.serverFps }} fps</span>
          </template>
        </div>
        <div class="rs-hud rs-hud-r">
          <span class="dot" :class="streaming ? 'live' : 'offline'" />
          <span>{{ recording.serial || '未连接设备' }}</span>
          <span v-if="liveHint">· {{ liveHint }}</span>
        </div>

        <canvas
          ref="canvasRef"
          class="mirror-canvas rs-canvas"
          :class="{ 'is-readonly': isPhysical || isPaused }"
          @pointerdown="handlePointerDown"
          @pointermove="handlePointerMove"
          @pointerup="handlePointerUp"
          @pointercancel="handlePointerCancel"
        />

        <MirrorStatusOverlay
          :status="mirror.status.value"
          :error="mirror.error.value"
          :hello="mirror.hello.value"
          :has-frame="mirror.stats.value.decoded > 0"
          @start="mirror.startMirror()"
          @retry="mirror.reconnect()"
        />

        <div class="rs-alerts">
          <Notice v-if="captureError" severity="danger" title="触摸采集中断" variant="compact">
            {{ captureError }}（录制可能不完整，建议停止后重新创建。）
          </Notice>
          <Notice
            v-else-if="fallbackNotice && fallbackNotice.severity !== 'info' && isRecording"
            :severity="fallbackNotice.severity"
            :title="fallbackNotice.title"
            variant="compact"
          >
            {{ fallbackNotice.description }}
          </Notice>
          <div v-if="mirrorError || mirror.error.value" class="rs-error" role="alert">
            {{ mirrorError ?? mirror.error.value }}
          </div>
        </div>

        <div class="rs-hint">{{ mirrorHint }}</div>
      </section>

      <aside class="rs-panel" aria-label="捕获的事件">
        <div class="rs-panel-head">
          <span>捕获的事件</span>
          <span class="rs-panel-count">{{ eventCount }}</span>
          <span class="spacer" />
          <button type="button" class="rs-mark" @click="openMark">
            <SignalIcon name="plus" :size="12" />
            标记节点
          </button>
        </div>

        <div ref="listRef" class="rs-events">
          <template
            v-for="(item, index) in items"
            :key="item.kind === 'event' ? `e${item.event.seq}` : item.draft.id"
          >
            <div v-if="item.kind === 'event'" class="rs-ev" :class="{ 'is-current': index === currentRowIndex }">
              <span class="rs-time">{{ eventTimeText(item.event) }}</span>
              <div class="rs-ev-main">
                <div class="rs-ev-line">
                  <StatusTag :tone="eventKindTag(item.event.kind || '').tone">
                    {{ eventKindTag(item.event.kind || '').tag }}
                  </StatusTag>
                  <span class="rs-desc">{{ recordingEventDescription(item.event) }}</span>
                </div>
                <div class="rs-target">{{ item.event.payload.text ?? '' }}</div>
              </div>
            </div>
            <div v-else class="rs-ev is-custom">
              <span class="rs-time">#{{ item.draft.anchorSeq ?? '—' }}</span>
              <div class="rs-ev-main">
                <div class="rs-ev-line">
                  <StatusTag tone="violet">CUSTOM</StatusTag>
                  <span class="rs-desc">{{ item.draft.name }}</span>
                </div>
                <div class="rs-target">{{ item.draft.target || '—' }}</div>
              </div>
            </div>
          </template>
          <div v-if="items.length === 0" class="rs-events-empty">
            等待第 1 个事件…在设备上操作后会自动记录。
          </div>
        </div>

        <div class="rs-panel-foot">
          <span>停止后自动保存为草稿<template v-if="customCount > 0"> · 已标记 {{ customCount }} 个自定义节点</template></span>
          <span class="spacer" />
          <span class="mono">{{ formatElapsedClock(elapsedMs) }}</span>
        </div>
      </aside>
    </div>

    <CustomNodeDialog v-model:open="markOpen" :anchor-seq="lastEventSeq" @add="addCustomNode" />
  </div>
</template>

<style scoped>
/* 会话态是固定全屏工作区（对齐 mockup）：舞台始终深色，其余用 token。 */
.recording-session {
  position: fixed;
  z-index: 30;
  top: var(--top);
  right: 0;
  bottom: var(--status);
  left: var(--rail);
  display: flex;
  flex-direction: column;
  background: var(--bg);
}

.rs-head {
  display: flex;
  align-items: center;
  gap: 9px;
  flex: none;
  flex-wrap: wrap;
  height: 52px;
  padding: 0 16px;
  border-bottom: 1px solid var(--line);
  background: var(--panel);
}

.rs-back {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}

.rs-back:hover {
  background: var(--panel-2);
  color: var(--ink);
}

.rs-live {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  color: var(--fail);
  font-size: 11px;
  font-weight: 600;
}

.is-paused .rs-live {
  color: var(--warn);
}

.rs-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--fail);
  box-shadow: 0 0 0 3px var(--fail-soft);
  animation: recPulse 1.4s ease-in-out infinite;
}

.is-paused .rs-dot {
  animation: none;
  opacity: 0.45;
  background: var(--warn);
  box-shadow: 0 0 0 3px var(--warn-soft);
}

@keyframes recPulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.35;
  }
}

.rs-name {
  max-width: 280px;
  overflow: hidden;
  color: var(--ink);
  font-size: 13px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rs-meta {
  overflow: hidden;
  color: var(--muted-2);
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rs-head .spacer {
  flex: 1;
}

.rs-timer {
  color: var(--ink);
  font-family: var(--mono);
  font-size: 18px;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.02em;
}

.rs-count {
  color: var(--muted);
  font-family: var(--mono);
  font-size: 10px;
  white-space: nowrap;
}

.rs-body {
  display: flex;
  flex: 1;
  min-height: 0;
}

.rs-stage {
  position: relative;
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  min-width: 0;
  overflow: hidden;
  background-color: var(--stage);
  background-image: radial-gradient(var(--stage-grid) 1px, transparent 1px);
  background-size: 16px 16px;
}

.rs-canvas {
  max-width: 100%;
  max-height: 100%;
}

.rs-canvas.is-readonly {
  cursor: default;
}

.rs-hud {
  position: absolute;
  top: 14px;
  left: 16px;
  z-index: 4;
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--muted);
  font-family: var(--mono);
  font-size: 9.5px;
  pointer-events: none;
}

.rs-hud-r {
  right: 16px;
  left: auto;
  max-width: 46%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rs-rec {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--fail);
  font-weight: 600;
}

.rs-rec i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--fail);
  animation: recPulse 1.4s ease-in-out infinite;
}

.is-paused .rs-rec {
  color: var(--warn);
}

.is-paused .rs-rec i {
  animation: none;
  background: var(--warn);
}

.rs-stage .dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.rs-stage .dot.live {
  background: var(--pass);
  box-shadow: 0 0 0 3px var(--pass-soft);
}

.rs-stage .dot.offline {
  background: var(--muted-2);
}

.rs-alerts {
  position: absolute;
  top: 40px;
  left: 16px;
  right: 16px;
  z-index: 5;
  display: flex;
  max-width: 560px;
  flex-direction: column;
  gap: 5px;
  pointer-events: none;
}

.rs-alerts :deep(.app-notice) {
  pointer-events: auto;
}

.rs-error {
  padding: 4px 8px;
  border-radius: 5px;
  background: rgba(10, 14, 20, 0.82);
  color: #ff9a9a;
  font-size: 10px;
  pointer-events: auto;
}

.rs-hint {
  position: absolute;
  bottom: 14px;
  left: 50%;
  z-index: 4;
  color: var(--muted-2);
  font-size: 10.5px;
  white-space: nowrap;
  transform: translateX(-50%);
  pointer-events: none;
}

.rs-stage :deep(.mirror-placeholder) {
  position: absolute;
  inset: 0;
  z-index: 3;
}

.rs-panel {
  display: flex;
  width: 340px;
  flex: none;
  flex-direction: column;
  min-height: 0;
  border-left: 1px solid var(--line);
  background: var(--panel);
}

.rs-panel-head {
  display: flex;
  align-items: center;
  gap: 7px;
  flex: none;
  height: 44px;
  padding: 0 14px;
  border-bottom: 1px solid var(--line);
  color: var(--ink);
  font-size: 11px;
  font-weight: 600;
}

.rs-panel-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 17px;
  padding: 0 5px;
  border-radius: 9px;
  background: var(--panel-3);
  color: var(--muted);
  font-family: var(--mono);
  font-size: 9px;
}

.rs-panel-head .spacer {
  flex: 1;
}

.rs-mark {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--panel-2);
  color: var(--muted);
  font-size: 10px;
  cursor: pointer;
}

.rs-mark:hover {
  border-color: var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent);
}

.rs-events {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 2px 0;
}

.rs-ev {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--line-soft);
}

.rs-ev.is-current {
  background: var(--accent-soft);
}

.rs-ev.is-custom {
  border-left: 2px solid var(--accent);
  background: var(--accent-soft);
}

.rs-time {
  width: 42px;
  flex: none;
  padding-top: 1px;
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 9.5px;
  text-align: right;
}

.rs-ev-main {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}

.rs-ev-line {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.rs-desc {
  overflow: hidden;
  color: var(--ink-2);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rs-target {
  overflow: hidden;
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 9px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rs-events-empty {
  padding: 18px 14px;
  color: var(--muted-2);
  font-size: 11px;
  line-height: 1.6;
  text-align: center;
}

.rs-panel-foot {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
  flex-wrap: wrap;
  padding: 9px 14px;
  border-top: 1px solid var(--line);
  color: var(--muted-2);
  font-size: 9.5px;
}

.rs-panel-foot .spacer {
  flex: 1;
}

@media (max-width: 1100px) {
  .rs-body {
    flex-direction: column;
  }

  .rs-panel {
    width: 100%;
    height: 220px;
    border-top: 1px solid var(--line);
    border-left: 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .rs-dot,
  .rs-rec i {
    animation: none;
  }
}
</style>