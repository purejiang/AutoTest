<script setup lang="ts">
// 录制回放：分段 mp4 自动续播 + 一条内容时间轴 + 事件刻度。
// 段间空隙已压缩；事件墙钟通过 meta.video.segments 映射到内容时间。
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import type { Recording, RecordingEvent } from '@/types/api'
import { usePersistentFlag } from '@/composables/usePersistentFlag'
import { formatBytes, formatElapsedClock } from '@/lib/format'
import SignalIcon from '@/components/SignalIcon.vue'
import StatusTag from '@/components/StatusTag.vue'

import EventMap from './EventMap.vue'
import RecordingPathOverlay from './RecordingPathOverlay.vue'
import {
  clampPlaybackRate,
  contentMsFromRatio,
  neighbourPoint,
  ratioFromContent,
  togglePlaybackRate,
  type PlaybackRate,
} from './lib/timelineLink'
import {
  buildRecordingTimeline,
  findEventPoint,
  formatVideoStatus,
  parseRecordingVideoMeta,
  segmentAtContent,
  videoContentRect,
} from './lib/recordingVideo'

const props = withDefaults(
  defineProps<{
    recording: Recording
    events: RecordingEvent[]
    selectedSeq?: number | null
  }>(),
  { selectedSeq: null },
)

const emit = defineEmits<{
  'select-event': [seq: number]
  /** 播放头经过的最新事件（null = 尚未开始/无事件），用于事件流"当前事件"高亮。 */
  'active-event': [seq: number | null]
  'delete-video': []
}>()

const videoRef = ref<HTMLVideoElement | null>(null)
const meta = computed(() => parseRecordingVideoMeta(props.recording))
const timeline = computed(() => buildRecordingTimeline(meta.value?.segments ?? [], props.events))
const segments = computed(() => timeline.value.segments)
const totalMs = computed(() => timeline.value.totalMs)
const currentIndex = ref(0)
const currentSegment = computed(() => segments.value[currentIndex.value] ?? null)
const currentUrl = computed(() => currentSegment.value?.url ?? null)
const currentContentMs = ref(0)
const playing = ref(false)
const error = ref<string | null>(null)
const playbackRate = ref<PlaybackRate>(1)
const dragging = ref(false)
const pendingSeekMs = ref<number | null>(null)
const pendingPlay = ref(false)
const stageRef = ref<HTMLElement | null>(null)
const overlayRect = ref({ left: 0, top: 0, width: 0, height: 0 })
const intrinsicSize = ref({ width: 0, height: 0 })
const showPaths = usePersistentFlag('autotest.recording.show-paths')
let overlayObserver: ResizeObserver | null = null

const hasVideo = computed(() => segments.value.length > 0 && Boolean(currentUrl.value))
const statusText = computed(() => (meta.value ? formatVideoStatus(meta.value.status) : '无视频'))
const canDelete = computed(
  () => Boolean(meta.value && meta.value.segments.length > 0) && !['recording', 'paused', 'starting'].includes(meta.value?.status ?? ''),
)
const progressPercent = computed(() => ratioFromContent(currentContentMs.value, totalMs.value) * 100)
const segmentLabel = computed(() =>
  segments.value.length > 0 ? `第 ${currentIndex.value + 1} / ${segments.value.length} 段` : '',
)
const prevEvent = computed(() => neighbourPoint(timeline.value.events, props.selectedSeq, -1))
const nextEvent = computed(() => neighbourPoint(timeline.value.events, props.selectedSeq, 1))
const playLabel = computed(() => (playing.value ? '暂停回放' : '播放回放'))

const currentSegmentEvents = computed(() => {
  const index = currentSegment.value?.index
  if (index === undefined || index === null) return []
  return timeline.value.events
    .filter((point) => point.segmentIndex === index)
    .map((point) => point.event)
})

const overlayScreen = computed<[number, number] | null>(() => {
  const segment = currentSegment.value
  const segmentScreen = segment?.screen
  if (
    Array.isArray(segmentScreen) &&
    segmentScreen.length >= 2 &&
    Number(segmentScreen[0]) > 0 &&
    Number(segmentScreen[1]) > 0
  ) {
    return [Number(segmentScreen[0]), Number(segmentScreen[1])]
  }
  const metaScreen = (props.recording.meta as Record<string, unknown> | undefined)?.screen
  if (
    Array.isArray(metaScreen) &&
    metaScreen.length >= 2 &&
    Number(metaScreen[0]) > 0 &&
    Number(metaScreen[1]) > 0
  ) {
    return [Number(metaScreen[0]), Number(metaScreen[1])]
  }
  const size = intrinsicSize.value
  if (size.width > 0 && size.height > 0) return [size.width, size.height]
  return null
})

const activeSeq = computed<number | null>(() => {
  const index = currentSegment.value?.index
  if (index === undefined || index === null) return null
  let best: { seq: number; contentMs: number } | null = null
  for (const point of timeline.value.events) {
    if (point.segmentIndex !== index) continue
    if (point.contentMs > currentContentMs.value + 1) continue
    if (!best || point.contentMs >= best.contentMs) {
      best = { seq: point.event.seq, contentMs: point.contentMs }
    }
  }
  return best?.seq ?? null
})

function updateOverlayRect(): void {
  const stage = stageRef.value
  const video = videoRef.value
  if (!stage || !video || video.videoWidth <= 0 || video.videoHeight <= 0) {
    overlayRect.value = { left: 0, top: 0, width: 0, height: 0 }
    return
  }
  intrinsicSize.value = { width: video.videoWidth, height: video.videoHeight }
  const stageRect = stage.getBoundingClientRect()
  const videoRect = video.getBoundingClientRect()
  const content = videoContentRect(
    videoRect.width,
    videoRect.height,
    video.videoWidth,
    video.videoHeight,
  )
  overlayRect.value = {
    left: videoRect.left - stageRect.left + content.left,
    top: videoRect.top - stageRect.top + content.top,
    width: content.width,
    height: content.height,
  }
}

function scheduleOverlayRect(): void {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(updateOverlayRect)
  else updateOverlayRect()
}

function clampIndex(index: number): number {
  return Math.min(Math.max(0, index), Math.max(0, segments.value.length - 1))
}

function updateContent(): void {
  const video = videoRef.value
  const segment = currentSegment.value
  if (!video || !segment) return
  const localMs = Number.isFinite(video.currentTime) ? video.currentTime * 1000 : 0
  currentContentMs.value = Math.min(totalMs.value, segment.media_start_ms + Math.max(0, localMs))
}

function playVideo(): void {
  const video = videoRef.value
  if (!video) return
  const promise = video.play()
  if (promise) void promise.catch(() => undefined)
}

function togglePlay(): void {
  const video = videoRef.value
  if (!video) return
  if (video.paused) playVideo()
  else video.pause()
}

function onLoadedMetadata(): void {
  const video = videoRef.value
  if (!video) return
  scheduleOverlayRect()
  if (pendingSeekMs.value !== null) {
    const seconds = pendingSeekMs.value / 1000
    try {
      video.currentTime = Math.max(0, Math.min(seconds, Math.max(0, video.duration || seconds)))
    } catch {
      // 某些浏览器 metadata 尚未可 seek，timeupdate 会继续校正
    }
    pendingSeekMs.value = null
  }
  video.playbackRate = playbackRate.value
  updateContent()
  if (pendingPlay.value) {
    pendingPlay.value = false
    playVideo()
  }
}

function onTimeUpdate(): void {
  updateContent()
}

function onEnded(): void {
  const next = currentIndex.value + 1
  if (next < segments.value.length) {
    currentIndex.value = next
    pendingSeekMs.value = 0
    pendingPlay.value = true
    currentContentMs.value = segments.value[next].media_start_ms
    return
  }
  playing.value = false
}

function onPlay(): void {
  playing.value = true
  error.value = null
  const video = videoRef.value
  if (video) video.playbackRate = playbackRate.value
}

function onPause(): void {
  playing.value = false
}

function onVideoError(): void {
  error.value = '该分段视频无法播放（文件可能被删除或编码不受支持）'
  playing.value = false
}

function seekContent(contentMs: number, autoplay = true): void {
  const position = segmentAtContent(timeline.value, contentMs)
  if (!position) return
  const index = segments.value.findIndex((segment) => segment.index === position.segment.index)
  if (index < 0) return
  if (index === currentIndex.value) {
    const video = videoRef.value
    if (video) {
      video.currentTime = position.localMs / 1000
      if (autoplay) playVideo()
    }
    currentContentMs.value = position.segment.media_start_ms + position.localMs
    return
  }
  currentIndex.value = index
  currentContentMs.value = position.segment.media_start_ms + position.localMs
  pendingSeekMs.value = position.localMs
  pendingPlay.value = autoplay
}

function seekFromPointer(event: PointerEvent): void {
  const target = event.currentTarget as HTMLElement | null
  if (!target || totalMs.value <= 0) return
  const rect = target.getBoundingClientRect()
  if (rect.width <= 0) return
  const ratio = (event.clientX - rect.left) / rect.width
  // 拖动时不自动播放，松手后保持原播放状态（播放中点进度条会继续播）。
  seekContent(contentMsFromRatio(ratio, totalMs.value), !dragging.value)
}

function onTrackPointerDown(event: PointerEvent): void {
  if (totalMs.value <= 0) return
  dragging.value = true
  const target = event.currentTarget as HTMLElement | null
  target?.setPointerCapture?.(event.pointerId)
  seekFromPointer(event)
}

function onTrackPointerMove(event: PointerEvent): void {
  if (!dragging.value) return
  seekFromPointer(event)
}

function onTrackPointerUp(event: PointerEvent): void {
  if (!dragging.value) return
  const target = event.currentTarget as HTMLElement | null
  target?.releasePointerCapture?.(event.pointerId)
  seekFromPointer(event)
  dragging.value = false
}

function onTrackKeydown(event: KeyboardEvent): void {
  if (totalMs.value <= 0) return
  const step = event.shiftKey ? 5000 : 1000
  let next = currentContentMs.value
  if (event.key === 'ArrowLeft') next -= step
  else if (event.key === 'ArrowRight') next += step
  else if (event.key === 'Home') next = 0
  else if (event.key === 'End') next = totalMs.value
  else return
  event.preventDefault()
  seekContent(next, false)
}

function setPlaybackRate(rate: PlaybackRate): void {
  const next = clampPlaybackRate(rate)
  playbackRate.value = next
  const video = videoRef.value
  if (video) video.playbackRate = next
}

function toggleRate(): void {
  setPlaybackRate(togglePlaybackRate(playbackRate.value))
}

function jumpToNeighbour(delta: number): void {
  const point = neighbourPoint(timeline.value.events, props.selectedSeq, delta)
  if (point) selectEvent(point.event.seq)
}

function selectEvent(seq: number): void {
  const point = findEventPoint(timeline.value, seq)
  emit('select-event', seq)
  if (point) seekContent(point.contentMs)
}

function seekToSeq(seq: number): void {
  const point = findEventPoint(timeline.value, seq)
  if (!point) return
  seekContent(point.contentMs)
}

function previousSegment(): void {
  if (currentIndex.value <= 0) return
  const index = currentIndex.value - 1
  currentIndex.value = index
  currentContentMs.value = segments.value[index].media_start_ms
  pendingSeekMs.value = 0
  pendingPlay.value = true
}

function nextSegment(): void {
  if (currentIndex.value >= segments.value.length - 1) return
  const index = currentIndex.value + 1
  currentIndex.value = index
  currentContentMs.value = segments.value[index].media_start_ms
  pendingSeekMs.value = 0
  pendingPlay.value = true
}

function redownloadCurrent(): void {
  const url = currentUrl.value
  if (!url) return
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `recording-${props.recording.id}-seg-${currentIndex.value}.mp4`
  anchor.click()
}

watch(
  () => segments.value.length,
  (length) => {
    if (length === 0) {
      currentIndex.value = 0
      currentContentMs.value = 0
      return
    }
    currentIndex.value = clampIndex(currentIndex.value)
  },
)

watch(
  () => props.recording.id,
  () => {
    currentIndex.value = 0
    currentContentMs.value = 0
    playing.value = false
    error.value = null
  },
)

onMounted(() => {
  window.addEventListener('resize', scheduleOverlayRect)
  if (typeof ResizeObserver !== 'undefined') {
    overlayObserver = new ResizeObserver(scheduleOverlayRect)
    if (stageRef.value) overlayObserver.observe(stageRef.value)
    if (videoRef.value) overlayObserver.observe(videoRef.value)
  }
  scheduleOverlayRect()
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', scheduleOverlayRect)
  overlayObserver?.disconnect()
  overlayObserver = null
})

watch(currentIndex, () => {
  void nextTick(scheduleOverlayRect)
})

watch(activeSeq, (seq) => emit('active-event', seq), { immediate: true })

watch(
  () => currentUrl.value,
  () => {
    void nextTick(scheduleOverlayRect)
  },
)

watch(hasVideo, (value) => {
  if (!value || typeof ResizeObserver === 'undefined') return
  overlayObserver?.disconnect()
  overlayObserver = new ResizeObserver(scheduleOverlayRect)
  if (stageRef.value) overlayObserver.observe(stageRef.value)
  if (videoRef.value) overlayObserver.observe(videoRef.value)
})

defineExpose({ seekToSeq, seekContent, play: playVideo })
</script>

<template>
  <section class="recording-playback card">
    <div class="card-head">
      <h2>视频回放</h2>
      <StatusTag class="video-status" :tone="hasVideo ? 'green' : 'gray'">{{ statusText }}</StatusTag>
      <span v-if="meta && meta.total_bytes > 0" class="hint">{{ formatBytes(meta.total_bytes) }}</span>
      <span class="spacer" />
      <el-button v-if="hasVideo" size="small" text @click="showPaths = !showPaths">
        {{ showPaths ? '隐藏操作路径' : '显示操作路径' }}
      </el-button>
      <el-button size="small" text :disabled="!currentUrl" @click="redownloadCurrent">
        <SignalIcon name="download" :size="13" />
        下载本段
      </el-button>
      <el-button v-if="canDelete" size="small" text type="danger" @click="emit('delete-video')">
        <SignalIcon name="trash" :size="13" />
        删除视频
      </el-button>
    </div>

    <div v-if="hasVideo" class="playback-body">
      <div ref="stageRef" class="playback-stage">
        <video
          ref="videoRef"
          class="playback-video"
          :src="currentUrl ?? undefined"
          controls
          preload="metadata"
          playsinline
          @loadedmetadata="onLoadedMetadata"
          @timeupdate="onTimeUpdate"
          @ended="onEnded"
          @play="onPlay"
          @pause="onPause"
          @error="onVideoError"
        />
        <RecordingPathOverlay
          v-if="showPaths && overlayScreen"
          :events="currentSegmentEvents"
          :screen="overlayScreen"
          :rect="overlayRect"
          :selected-seq="selectedSeq"
          :active-seq="activeSeq"
        />
        <div class="playback-controls">
          <el-button
            size="small"
            circle
            :aria-label="playLabel"
            :title="playLabel"
            @click="togglePlay"
          >
            <SignalIcon :name="playing ? 'pause' : 'play'" :size="13" />
          </el-button>
          <span class="mono playback-time">{{ formatElapsedClock(currentContentMs) }} / {{ formatElapsedClock(totalMs) }}</span>
          <span class="hint">{{ segmentLabel }}</span>
          <div class="rate-group" role="group" aria-label="播放倍速">
            <button
              v-for="rate in [1, 2] as const"
              :key="rate"
              type="button"
              class="rate-btn"
              :class="{ active: playbackRate === rate }"
              :aria-pressed="playbackRate === rate"
              @click="setPlaybackRate(rate)"
            >
              {{ rate }}x
            </button>
          </div>
          <span class="spacer" />
          <el-button size="small" text :disabled="!prevEvent" @click="jumpToNeighbour(-1)">
            上一事件
          </el-button>
          <el-button size="small" text :disabled="!nextEvent" @click="jumpToNeighbour(1)">
            下一事件
          </el-button>
          <el-button size="small" text :disabled="currentIndex <= 0" @click="previousSegment">上一段</el-button>
          <el-button size="small" text :disabled="currentIndex >= segments.length - 1" @click="nextSegment">下一段</el-button>
        </div>
        <div v-if="error" class="playback-error">{{ error }}</div>
      </div>

      <div
        class="content-track"
        :class="{ 'is-dragging': dragging }"
        role="slider"
        tabindex="0"
        aria-label="回放进度（左右方向键微调，Shift 加速）"
        :aria-valuenow="Math.round(currentContentMs)"
        aria-valuemin="0"
        :aria-valuemax="totalMs"
        @pointerdown="onTrackPointerDown"
        @pointermove="onTrackPointerMove"
        @pointerup="onTrackPointerUp"
        @pointercancel="onTrackPointerUp"
        @keydown="onTrackKeydown"
      >
        <div class="content-fill" :style="{ width: `${progressPercent}%` }" />
        <button
          v-for="point in timeline.events"
          :key="point.event.seq"
          type="button"
          class="event-tick"
          :class="{ selected: point.event.seq === selectedSeq }"
          :style="{ left: `${point.percent}%` }"
          :title="`事件 #${point.event.seq}`"
          @click.stop="selectEvent(point.event.seq)"
        />
      </div>

      <div class="playback-foot">
        <span class="hint">段间空隙已压缩 · 事件刻度可点击跳转 · 事件行点击也会定位</span>
        <span v-if="meta?.status === 'partial'" class="playback-warn">部分分段失败，已保留可播放片段</span>
        <span v-if="meta?.status === 'disk_full'" class="playback-warn">磁盘不足，录屏已提前停止</span>
        <span v-if="meta?.status === 'capped'" class="playback-warn">达到录屏时长上限</span>
      </div>
    </div>

    <div v-else class="playback-empty">
      <div class="playback-status">
        <strong>{{ statusText }}</strong>
        <span v-if="meta?.error" class="hint">{{ meta.error }}</span>
        <span v-else-if="meta?.status === 'recording' || meta?.status === 'paused'" class="hint">
          录屏分段正在生成；停止录制后可完整回放。
        </span>
        <span v-else class="hint">没有可播放的视频分段，使用坐标示意图查看点击位置。</span>
      </div>
      <EventMap :events="events" :selected-seq="selectedSeq" @select="selectEvent" />
    </div>
  </section>
</template>

<style scoped>
.recording-playback {
  min-width: 0;
}

.video-status {
  flex: none;
}

.playback-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.playback-stage {
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: center;
  min-height: 180px;
  background: #0a0c10;
  border-radius: 7px;
  overflow: hidden;
}

.playback-video {
  width: 100%;
  max-height: 440px;
  background: #000;
}

.playback-controls {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding: 5px 7px;
  border-top: 1px solid rgba(148, 163, 184, 0.18);
  background: var(--surface-2);
  color: var(--ink);
}

.playback-time {
  font-size: 10px;
  color: var(--ink);
}

.playback-controls .hint {
  color: var(--muted-2);
  font-size: 9.5px;
}

.playback-error {
  position: absolute;
  top: 8px;
  left: 8px;
  right: 8px;
  padding: 5px 8px;
  border-radius: 5px;
  background: rgba(127, 29, 29, 0.85);
  color: #fecaca;
  font-size: 10px;
}

.rate-group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 1px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--panel-2);
}

.rate-btn {
  height: 20px;
  padding: 0 6px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--muted);
  font-family: var(--mono);
  font-size: 10px;
  cursor: pointer;
}

.rate-btn:hover {
  color: var(--ink);
}

.rate-btn.active {
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 600;
}

.content-track {
  position: relative;
  height: 16px;
  flex: none;
  margin: 2px 2px 0;
  border-radius: 8px;
  background: var(--panel-3);
  cursor: pointer;
  touch-action: none;
  outline: none;
}

.content-track:focus-visible {
  box-shadow: 0 0 0 2px var(--accent-glow);
}

.content-track.is-dragging {
  cursor: grabbing;
}

.content-fill {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  border-radius: 8px;
  background: var(--accent);
  opacity: 0.75;
  pointer-events: none;
}

.event-tick {
  position: absolute;
  top: -3px;
  width: 5px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: 2px;
  background: var(--amber);
  transform: translateX(-50%);
  cursor: pointer;
  opacity: 0.85;
}

.event-tick.selected {
  width: 7px;
  background: var(--red);
  opacity: 1;
}

.playback-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.playback-foot .hint {
  color: var(--muted-2);
  font-size: 9.5px;
}

.playback-warn {
  color: var(--amber);
  font-size: 9.5px;
}

.playback-empty {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.playback-status {
  display: flex;
  align-items: baseline;
  gap: 6px;
  flex-wrap: wrap;
  color: var(--muted);
  font-size: 10.5px;
}

.playback-status strong {
  color: var(--ink);
}

.playback-status .hint {
  color: var(--muted-2);
  font-size: 9.5px;
}
</style>
