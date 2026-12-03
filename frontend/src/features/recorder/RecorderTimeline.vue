<script setup lang="ts">
// 详情页时间轴（mockup `.timeline`）：事件点 + 播放头 + 刻度 + 1x/2x + 时间；
// 点击/拖动定位，左右方向键微调。播放引擎（真实视频或模拟播放头）由父级持有。
import { computed } from 'vue'

import type { RecordingTimeline } from './lib/recordingVideo'
import { formatElapsedClock } from '@/lib/format'

import { activePointAt, clampPlaybackRate, contentMsFromRatio, ratioFromContent, type PlaybackRate } from './lib/timelineLink'
import { timelineRulerMarks } from './lib/detailTimeline'

const props = withDefaults(
  defineProps<{
    timeline: RecordingTimeline
    currentMs: number
    speed?: PlaybackRate
    playing?: boolean
  }>(),
  { speed: 1, playing: false },
)

const emit = defineEmits<{
  seek: [contentMs: number]
  'update:speed': [rate: PlaybackRate]
  'toggle-play': []
}>()

const totalMs = computed(() => props.timeline.totalMs)
const percent = computed(() => ratioFromContent(props.currentMs, totalMs.value) * 100)
const ruler = computed(() => timelineRulerMarks(totalMs.value))
const currentSeq = computed(() => activePointAt(props.timeline.events, props.currentMs)?.event.seq ?? null)
const hasEvents = computed(() => props.timeline.events.length > 0)

function seekFromPointer(event: PointerEvent): void {
  const target = event.currentTarget as HTMLElement | null
  if (!target || totalMs.value <= 0) return
  const rect = target.getBoundingClientRect()
  if (rect.width <= 0) return
  emit('seek', contentMsFromRatio((event.clientX - rect.left) / rect.width, totalMs.value))
}

function onPointerDown(event: PointerEvent): void {
  if (totalMs.value <= 0) return
  const target = event.currentTarget as HTMLElement | null
  target?.setPointerCapture?.(event.pointerId)
  seekFromPointer(event)
}

function onPointerMove(event: PointerEvent): void {
  if (totalMs.value <= 0) return
  if ((event.buttons ?? 1) === 0) return
  seekFromPointer(event)
}

function onPointerUp(event: PointerEvent): void {
  const target = event.currentTarget as HTMLElement | null
  target?.releasePointerCapture?.(event.pointerId)
  seekFromPointer(event)
}

function onKeydown(event: KeyboardEvent): void {
  if (totalMs.value <= 0) return
  const step = event.shiftKey ? 5000 : 1000
  let next = props.currentMs
  if (event.key === 'ArrowLeft') next -= step
  else if (event.key === 'ArrowRight') next += step
  else if (event.key === 'Home') next = 0
  else if (event.key === 'End') next = totalMs.value
  else if (event.key === ' ') {
    event.preventDefault()
    emit('toggle-play')
    return
  } else return
  event.preventDefault()
  emit('seek', Math.min(totalMs.value, Math.max(0, next)))
}

function setSpeed(rate: PlaybackRate): void {
  emit('update:speed', clampPlaybackRate(rate))
}

function isSamplePill(kind: string): boolean {
  const value = String(kind ?? '').toLowerCase()
  return value === 'swipe' || value === 'drag' || value === 'input'
}

defineExpose({ totalMs })
</script>

<template>
  <section class="rec-timeline-block">
    <div class="tl-head">
      <span class="eyebrow">时间轴</span>
      <div class="tl-controls">
        <span class="mono tl-time">
          {{ formatElapsedClock(currentMs) }} / {{ formatElapsedClock(totalMs) }}
        </span>
        <div class="segmented tl-speed" role="group" aria-label="播放倍速">
          <button
            v-for="rate in [1, 2] as const"
            :key="rate"
            type="button"
            :class="{ 'is-active': speed === rate }"
            :aria-pressed="speed === rate"
            @click="setSpeed(rate)"
          >
            {{ rate }}×
          </button>
        </div>
      </div>
    </div>

    <div
      class="timeline"
      :class="{ 'is-empty': !hasEvents }"
      role="slider"
      tabindex="0"
      aria-label="录制时间轴：左右方向键微调，Shift 加速，空格播放/暂停"
      :aria-valuenow="Math.round(currentMs)"
      aria-valuemin="0"
      :aria-valuemax="totalMs"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
      @keydown="onKeydown"
    >
      <div class="tl-fill" :style="{ width: `${percent}%` }" />
      <i
        v-for="point in timeline.events"
        :key="point.event.seq"
        class="ev"
        :class="{ s: isSamplePill(point.event.kind), current: point.event.seq === currentSeq }"
        :style="{ left: `${point.percent}%` }"
        :title="`#${point.event.seq} ${point.event.kind}`"
      />
      <i class="ph" :style="{ left: `${percent}%` }" aria-hidden="true" />
      <div class="ruler" aria-hidden="true">
        <span v-for="mark in ruler" :key="mark.ms">{{ mark.label }}</span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.rec-timeline-block {
  flex: none;
  padding: 0 16px;
}

.tl-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}

.eyebrow {
  color: var(--muted);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.tl-controls {
  display: flex;
  align-items: center;
  gap: 8px;
}

.tl-time {
  color: var(--muted-2);
  font-size: 9.5px;
  font-variant-numeric: tabular-nums;
}

.segmented {
  display: inline-flex;
  padding: 2px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--panel-2);
}

.segmented button {
  min-width: 26px;
  height: 20px;
  padding: 0 5px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--muted);
  font-family: var(--mono);
  font-size: 9.5px;
  cursor: pointer;
}

.segmented button:hover {
  color: var(--ink);
}

.segmented button.is-active {
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 600;
}

.timeline {
  position: relative;
  height: 46px;
  margin-bottom: 10px;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--panel-2);
  cursor: pointer;
  touch-action: none;
  outline: none;
}

.timeline:focus-visible {
  box-shadow: 0 0 0 2px var(--accent-glow);
}

.tl-fill {
  position: absolute;
  inset: 0 auto 0 0;
  background: linear-gradient(90deg, var(--accent-soft), transparent 70%);
  pointer-events: none;
}

.ev {
  position: absolute;
  top: 50%;
  width: 6px;
  height: 6px;
  border-radius: 1px;
  background: var(--accent);
  opacity: 0.85;
  transform: translate(-50%, -50%) rotate(45deg);
  pointer-events: none;
}

.ev.s {
  width: 5px;
  height: 5px;
  border-radius: 99px;
  background: var(--info);
  transform: translate(-50%, -50%);
}

.ev.current {
  background: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-soft);
  opacity: 1;
}

.ph {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1.5px;
  background: #fff;
  box-shadow: 0 0 10px rgba(255, 255, 255, 0.6);
  transform: translateX(-50%);
  pointer-events: none;
}

.rec-timeline-block :deep(.ruler),
.ruler {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  display: flex;
  justify-content: space-between;
  height: 13px;
  padding: 0 6px;
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 8px;
  pointer-events: none;
}

/* 时间轴横条始终深色（视频/媒体轨道语义），固定白色播放头不受主题影响。 */
</style>