<script setup lang="ts">
// 录制回放播放器（全屏浮层内容）：分段 mp4 自动续播 + 操作路径叠加 + 传输条。
// 详情页的 mockup 时间轴只负责定位；这个组件负责真正的音视频播放与分段切换。
// 无录屏 / 录屏不可用时退回事件坐标示意图（EventMap），回放定位能力不丢。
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
  neighbourPoint,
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
    /** 外部播放头（详情页时间轴）；播放中由 timeupdate 回写。 */
    contentMs?: number
    speed?: PlaybackRate
    /** 外部请求的播放状态（打开浮层时自动播）。 */
    playing?: boolean
    selectedSeq?: number | null
  }>(),
  { contentMs: 0, speed: 1, playing: false, selectedSeq: null },
)

const emit = defineEmits<{
  'update:contentMs': [value: number]
  'update:playing': [value: boolean]
  'select-event': [seq: number]
}>()

const videoRef = ref<HTMLVideoElement | null>(null)
const meta = computed(() => parseRecordingVideoMeta(props.recording))
const timeline = computed(() => buildRecordingTimeline(meta.value?.segments ?? [], props.events))
const segments = computed(() => timeline.value.segments)
const totalMs = computed(() => timeline.value.totalMs)
const currentIndex = ref(0)
const currentSegment = computed(() => segments.value[currentIndex.value] ?? null)
const currentUrl = computed(() => currentSegment.value?.url ?? null)
const currentContentMs = ref(Math.max(0, props.contentMs))
const internalPlaying = ref(false)
const error = ref<string | null>(null)
const pendingSeekMs = ref<number | null>(null)
const pendingPlay = ref(false)
const stageRef = ref<HTMLElement | null>(null)
const overlayRect = ref({ left: 0, top: 0, width: 0, height: 0 })
const intrinsicSize = ref({ width: 0, height: 0 })
const showPaths = usePersistentFlag('autotest.recording.show-paths')
let overlayObserver: ResizeObserver | null = null

const hasVideo = computed(() => segments.value.length > 0 && Boolean(currentUrl.value))
const statusText = computed(() => (meta.value ? formatVideoStatus(meta.value.status) : '无视频'))
const segmentLabel = computed(() =>
  segments.value.length > 0 ? `第 ${currentIndex.value + 1} / ${segments.value.length} 段` : '',
)
const prevEvent = computed(() => neighbourPoint(timeline.value.events, props.selectedSeq, -1))
const nextEvent = computed(() => neighbourPoint(timeline.value.events, props.selectedSeq, 1))
const playLabel = computed(() => (internalPlaying.value ? '暂停' : '播放'))

const activeSeq = computed<number | null>(() => {
  const index = currentSegment.value?.index
  if (index === undefined || index === null) return null
  let best: { seq: number; contentMs: number } | null = null
  for (const point of timeline.value.events) {
    if (point.segmentIndex !== index) continue
    if (point.contentMs > currentContentMs.value + 1) continue
    if (!best || point.contentMs >= best.contentMs) best = { seq: point.event.seq, contentMs: point.contentMs }
  }
  return best?.seq ?? null
})

const currentSegmentEvents = computed(() => {
  const index = currentSegment.value?.index
  if (index === undefined || index === null) return []
  return timeline.value.events.filter((point) => point.segmentIndex === index).map((point) => point.event)
})

const overlayScreen = computed<[number, number] | null>(() => {
  const segment = currentSegment.value
  const segmentScreen = segment?.screen
  if (Array.isArray(segmentScreen) && segmentScreen.length >= 2 && Number(segmentScreen[0]) > 0) {
    return [Number(segmentScreen[0]), Number(segmentScreen[1])]
  }
  const metaScreen = (props.recording.meta as Record<string, unknown> | undefined)?.screen
  if (Array.isArray(metaScreen) && metaScreen.length >= 2 && Number(metaScreen[0]) > 0) {
    return [Number(metaScreen[0]), Number(metaScreen[1])]
  }
  const size = intrinsicSize.value
  return size.width > 0 && size.height > 0 ? [size.width, size.height] : null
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
  const content = videoContentRect(videoRect.width, videoRect.height, video.videoWidth, video.videoHeight)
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
  emit('update:contentMs', currentContentMs.value)
}

function playVideo(): void {
  const video = videoRef.value
  if (!video) return
  const promise = video.play()
  if (promise) void promise.catch(() => undefined)
}

function pauseVideo(): void {
  videoRef.value?.pause()
}

function togglePlay(): void {
  if (internalPlaying.value) pauseVideo()
  else playVideo()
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
      // metadata 尚未可 seek 时由 timeupdate 继续校正
    }
    pendingSeekMs.value = null
  }
  video.playbackRate = clampPlaybackRate(props.speed)
  updateContent()
  if (pendingPlay.value || props.playing) {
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
    currentContentMs.value = segments.value[next]!.media_start_ms
    emit('update:contentMs', currentContentMs.value)
    return
  }
  internalPlaying.value = false
  emit('update:playing', false)
}

function onPlay(): void {
  internalPlaying.value = true
  error.value = null
  const video = videoRef.value
  if (video) video.playbackRate = clampPlaybackRate(props.speed)
  emit('update:playing', true)
}

function onPause(): void {
  internalPlaying.value = false
  emit('update:playing', false)
}

function onVideoError(): void {
  error.value = '该分段视频无法播放（文件可能被删除或编码不受支持）'
  internalPlaying.value = false
  emit('update:playing', false)
}

function seekContent(contentMs: number, autoplay = false): void {
  const position = segmentAtContent(timeline.value, contentMs)
  if (!position) return
  const index = segments.value.findIndex((segment) => segment.index === position.segment.index)
  if (index < 0) return
  if (index === currentIndex.value) {
    const video = videoRef.value
    if (video) {
      try {
        video.currentTime = position.localMs / 1000
      } catch {
        // metadata 未就绪时交给 pendingSeek
      }
      if (autoplay) playVideo()
    }
    currentContentMs.value = position.segment.media_start_ms + position.localMs
    emit('update:contentMs', currentContentMs.value)
    return
  }
  currentIndex.value = index
  currentContentMs.value = position.segment.media_start_ms + position.localMs
  emit('update:contentMs', currentContentMs.value)
  pendingSeekMs.value = position.localMs
  pendingPlay.value = autoplay
}

function selectEvent(seq: number): void {
  const point = findEventPoint(timeline.value, seq)
  emit('select-event', seq)
  if (point) seekContent(point.contentMs)
}

function previousSegment(): void {
  if (currentIndex.value <= 0) return
  const index = currentIndex.value - 1
  currentIndex.value = index
  currentContentMs.value = segments.value[index]!.media_start_ms
  emit('update:contentMs', currentContentMs.value)
  pendingSeekMs.value = 0
  pendingPlay.value = internalPlaying.value
}

function nextSegment(): void {
  if (currentIndex.value >= segments.value.length - 1) return
  const index = currentIndex.value + 1
  currentIndex.value = index
  currentContentMs.value = segments.value[index]!.media_start_ms
  emit('update:contentMs', currentContentMs.value)
  pendingSeekMs.value = 0
  pendingPlay.value = internalPlaying.value
}

function jumpToNeighbour(delta: number): void {
  const point = neighbourPoint(timeline.value.events, props.selectedSeq, delta)
  if (point) selectEvent(point.event.seq)
}

function redownloadCurrent(): void {
  const url = currentUrl.value
  if (!url) return
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `recording-${props.recording.id}-seg-${currentIndex.value}.mp4`
  anchor.click()
}

// 外部播放头 / 倍速 / 播放请求同步（详情页时间轴或事件行触发）。
watch(
  () => props.contentMs,
  (value) => {
    if (!Number.isFinite(Number(value))) return
    const target = Math.max(0, Number(value))
    if (Math.abs(target - currentContentMs.value) < 120) return
    seekContent(target, false)
  },
)

watch(
  () => props.speed,
  (value) => {
    const video = videoRef.value
    if (video) video.playbackRate = clampPlaybackRate(value)
  },
)

watch(
  () => props.playing,
  (value) => {
    if (value) {
      pendingPlay.value = true
      playVideo()
    } else {
      pendingPlay.value = false
      pauseVideo()
    }
  },
  { immediate: true },
)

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
    internalPlaying.value = false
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
  const video = videoRef.value
  if (video) video.playbackRate = clampPlaybackRate(props.speed)
  if (props.playing) {
    pendingPlay.value = true
    playVideo()
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', scheduleOverlayRect)
  overlayObserver?.disconnect()
  overlayObserver = null
})

watch(currentIndex, () => {
  void nextTick(scheduleOverlayRect)
})

watch(
  () => currentUrl.value,
  () => {
    void nextTick(scheduleOverlayRect)
  },
)

defineExpose({ seekToSeq: (seq: number) => selectEvent(seq), seekContent, play: playVideo, pause: pauseVideo })
</script>

<template>
  <div class="recording-player">
    <div v-if="hasVideo" ref="stageRef" class="player-stage">
      <video
        ref="videoRef"
        class="playback-video"
        :src="currentUrl ?? undefined"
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
        v-if="showPaths && overlayScreen && overlayRect.width > 0"
        :events="currentSegmentEvents"
        :screen="overlayScreen"
        :rect="overlayRect"
        :selected-seq="selectedSeq"
        :active-seq="activeSeq"
      />
      <div v-if="error" class="player-error">{{ error }}</div>
    </div>

    <div v-else class="player-empty">
      <div class="player-status">
        <strong>{{ statusText }}</strong>
        <span v-if="meta?.error" class="hint">{{ meta.error }}</span>
        <span v-else class="hint">没有可播放的视频分段，使用坐标示意图查看点击位置。</span>
      </div>
      <EventMap :events="events" :selected-seq="selectedSeq" @select="selectEvent" />
    </div>

    <div class="player-controls">
      <button
        type="button"
        class="player-play"
        :aria-label="internalPlaying ? '暂停' : '播放'"
        :title="internalPlaying ? '暂停' : '播放'"
        @click="togglePlay"
      >
        <SignalIcon :name="internalPlaying ? 'pause' : 'play'" :size="14" />
      </button>
      <span class="mono player-time">
        {{ formatElapsedClock(currentContentMs) }} / {{ formatElapsedClock(totalMs) }}
      </span>
      <span class="hint player-segment">{{ segmentLabel }}</span>
      <span class="spacer" />
      <button type="button" class="player-btn" :disabled="!prevEvent" @click="jumpToNeighbour(-1)">
        上一事件
      </button>
      <button type="button" class="player-btn" :disabled="!nextEvent" @click="jumpToNeighbour(1)">
        下一事件
      </button>
      <button
        type="button"
        class="player-btn"
        :disabled="currentIndex <= 0"
        @click="previousSegment"
      >
        上一段
      </button>
      <button
        type="button"
        class="player-btn"
        :disabled="currentIndex >= segments.length - 1"
        @click="nextSegment"
      >
        下一段
      </button>
      <button type="button" class="player-btn" :disabled="!currentUrl" @click="redownloadCurrent">
        <SignalIcon name="download" :size="12" />
        下载本段
      </button>
      <button type="button" class="player-btn" @click="showPaths = !showPaths">
        {{ showPaths ? '隐藏路径' : '显示路径' }}
      </button>
    </div>

    <div v-if="meta" class="player-foot">
      <StatusTag :tone="meta.segments.length > 0 ? 'green' : 'gray'">{{ statusText }}</StatusTag>
      <span v-if="meta.total_bytes > 0" class="hint">{{ formatBytes(meta.total_bytes) }}</span>
      <span v-if="meta.status === 'partial'" class="player-warn">部分分段失败，已保留可播放片段</span>
      <span v-if="meta.status === 'disk_full'" class="player-warn">磁盘不足，录屏已提前停止</span>
      <span v-if="meta.status === 'capped'" class="player-warn">达到录屏时长上限</span>
      <span v-if="!hasVideo && events.length > 0" class="hint">坐标示意图可点击选中事件</span>
    </div>
  </div>
</template>

<style scoped>
.recording-player {
  display: flex;
  min-width: 0;
  flex-direction: column;
  min-height: 0;
}

.player-stage {
  position: relative;
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  min-height: 0;
  overflow: hidden;
  background: #000;
}

.playback-video {
  max-width: 100%;
  max-height: 100%;
  background: #000;
}

.player-error {
  position: absolute;
  top: 10px;
  left: 10px;
  right: 10px;
  padding: 6px 9px;
  border-radius: 6px;
  background: rgba(127, 29, 29, 0.85);
  color: #fecaca;
  font-size: 11px;
}

.player-empty {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  min-height: 0;
  padding: 18px;
  overflow: auto;
  background: var(--stage);
}

.player-status {
  display: none;
}

.player-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  flex-wrap: wrap;
  padding: 8px 12px;
  border-top: 1px solid var(--line);
  background: var(--panel);
}

.player-play {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid var(--line);
  border-radius: 50%;
  background: var(--panel-2);
  color: var(--ink);
  cursor: pointer;
}

.player-play:hover {
  border-color: var(--accent-line);
  color: var(--accent);
}

.player-time {
  color: var(--ink);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
}

.player-segment {
  color: var(--muted-2);
  font-size: 10px;
}

.player-controls .spacer {
  flex: 1;
}

.player-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--muted);
  font-size: 10.5px;
  cursor: pointer;
}

.player-btn:hover:not(:disabled) {
  border-color: var(--line);
  background: var(--panel-2);
  color: var(--ink);
}

.player-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.player-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  flex-wrap: wrap;
  padding: 5px 12px;
  border-top: 1px solid var(--line-soft);
  background: var(--panel-2);
}

.player-warn {
  color: var(--warn);
  font-size: 10px;
}

.player-empty :deep(.event-map) {
  width: min(460px, 100%);
}

@media (max-width: 640px) {
  .player-btn {
    padding: 0 6px;
  }
}
</style>