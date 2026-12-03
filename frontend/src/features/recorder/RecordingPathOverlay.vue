<script setup lang="ts">
// 视频画面上的操作路径叠加：点击点、按 seq 连成的操作轨迹、选中/播放中事件高亮。
// 纯展示、不接收指针；坐标使用设备像素（viewBox），由父组件把 SVG 定位到视频真实画面矩形上。
import { computed } from 'vue'

import type { RecordingEvent } from '@/types/api'

import { eventPathPoints, eventPoint } from './lib/recordingVideo'

const props = withDefaults(
  defineProps<{
    events: RecordingEvent[]
    /** 当前分段的设备显示尺寸（事件坐标空间）。 */
    screen: [number, number] | null
    /** 相对播放器容器的真实画面矩形（已扣掉黑边）。 */
    rect: { left: number; top: number; width: number; height: number }
    selectedSeq?: number | null
    /** 播放头经过的最新事件；与选中事件区分显示。 */
    activeSeq?: number | null
  }>(),
  { selectedSeq: null, activeSeq: null },
)

const KIND_LABELS: Record<string, string> = {
  tap: '点击',
  long_press: '长按',
  long_click: '长按',
  swipe: '滑动',
  drag: '拖拽',
  input: '输入',
  key: '按键',
  app: '应用',
}

interface Marker {
  seq: number
  kind: string
  x: number
  y: number
}

const ready = computed(
  () =>
    Boolean(props.screen && props.screen[0] > 0 && props.screen[1] > 0) &&
    props.rect.width > 0 &&
    props.rect.height > 0,
)

const screenWidth = computed(() => props.screen?.[0] ?? 0)
const screenHeight = computed(() => props.screen?.[1] ?? 0)
const dotRadius = computed(() => Math.max(7, Math.round(screenHeight.value * 0.0055)))
const ringRadius = computed(() => dotRadius.value * 2.4)
const labelSize = computed(() => Math.max(36, Math.round(screenHeight.value * 0.026)))

const markers = computed<Marker[]>(() => {
  if (!ready.value) return []
  const result: Marker[] = []
  for (const event of props.events) {
    const point = eventPoint(event)
    if (!point) continue
    result.push({ seq: event.seq, kind: event.kind, x: point.x, y: point.y })
  }
  return result
})

const trail = computed(() => {
  if (markers.value.length < 2) return ''
  return markers.value.map((marker) => `${marker.x},${marker.y}`).join(' ')
})

const swipePaths = computed(() => {
  if (!ready.value) return []
  return props.events.flatMap((event) => {
    const kind = String(event.kind || '').toLowerCase()
    if (kind !== 'swipe' && kind !== 'drag') return []
    const points = eventPathPoints(event)
    if (points.length < 2) return []
    return [
      {
        seq: event.seq,
        points: points.map((point) => `${point.x},${point.y}`).join(' '),
      },
    ]
  })
})

const selectedMarker = computed(
  () => markers.value.find((marker) => marker.seq === props.selectedSeq) ?? null,
)
const activeMarker = computed(() => markers.value.find((marker) => marker.seq === props.activeSeq) ?? null)
const label = computed(() => {
  const marker = selectedMarker.value
  if (!marker) return ''
  return `#${marker.seq} ${KIND_LABELS[marker.kind] ?? marker.kind}`
})
const labelPosition = computed(() => {
  const marker = selectedMarker.value
  if (!marker) return null
  const maxX = Math.max(4, screenWidth.value - labelSize.value * (label.value.length + 1))
  return {
    x: Math.max(4, Math.min(maxX, marker.x + ringRadius.value * 1.2)),
    y: Math.max(labelSize.value, marker.y - ringRadius.value),
  }
})

const style = computed(() => ({
  left: `${props.rect.left}px`,
  top: `${props.rect.top}px`,
  width: `${props.rect.width}px`,
  height: `${props.rect.height}px`,
}))
</script>

<template>
  <svg
    v-if="ready"
    class="recording-path-overlay"
    :style="style"
    :viewBox="`0 0 ${screenWidth} ${screenHeight}`"
    preserveAspectRatio="none"
    aria-hidden="true"
  >
    <polyline v-if="trail" class="path-trail" :points="trail" :stroke-width="Math.max(4, dotRadius * 0.35)" />
    <polyline
      v-for="path in swipePaths"
      :key="`path-${path.seq}`"
      class="path-swipe"
      :class="{ 'is-selected': path.seq === selectedSeq, 'is-active': path.seq === activeSeq }"
      :points="path.points"
      :stroke-width="Math.max(6, dotRadius * 0.5)"
    />
    <circle
      v-for="marker in markers"
      :key="`dot-${marker.seq}`"
      class="path-dot"
      :class="{ 'is-selected': marker.seq === selectedSeq, 'is-active': marker.seq === activeSeq }"
      :cx="marker.x"
      :cy="marker.y"
      :r="dotRadius"
      :stroke-width="Math.max(2, dotRadius * 0.25)"
    />
    <circle
      v-if="selectedMarker"
      class="path-ring is-selected"
      :cx="selectedMarker.x"
      :cy="selectedMarker.y"
      :r="ringRadius"
      :stroke-width="Math.max(4, dotRadius * 0.4)"
    />
    <circle
      v-if="activeMarker && activeMarker.seq !== selectedMarker?.seq"
      class="path-ring is-active"
      :cx="activeMarker.x"
      :cy="activeMarker.y"
      :r="ringRadius"
      :stroke-width="Math.max(4, dotRadius * 0.4)"
    />
    <text
      v-if="selectedMarker && labelPosition"
      class="path-label"
      :x="labelPosition.x"
      :y="labelPosition.y"
      :font-size="labelSize"
      :stroke-width="Math.max(4, labelSize * 0.12)"
    >
      {{ label }}
    </text>
  </svg>
</template>

<style scoped>
.recording-path-overlay {
  position: absolute;
  z-index: 2;
  overflow: visible;
  pointer-events: none;
}

.path-trail {
  fill: none;
  stroke: rgba(56, 189, 248, 0.16);
  stroke-linecap: round;
  stroke-linejoin: round;
}

.path-swipe {
  fill: none;
  stroke: rgba(56, 189, 248, 0.3);
  stroke-linecap: round;
  stroke-linejoin: round;
}

.path-swipe.is-selected {
  stroke: #fbbf24;
}

.path-swipe.is-active {
  stroke: #ffffff;
  opacity: 0.8;
}

.path-dot {
  fill: rgba(56, 189, 248, 0.62);
  stroke: rgba(15, 23, 42, 0.9);
}

.path-dot.is-selected {
  fill: #fbbf24;
}

.path-dot.is-active {
  fill: #ffffff;
}

.path-ring {
  fill: none;
}

.path-ring.is-selected {
  stroke: #fbbf24;
}

.path-ring.is-active {
  stroke: #ffffff;
  opacity: 0.7;
  animation: path-pulse 1.4s ease-in-out infinite;
}

.path-label {
  fill: #ffffff;
  font-weight: 650;
  paint-order: stroke;
  stroke: rgba(15, 23, 42, 0.88);
  stroke-linejoin: round;
}

@keyframes path-pulse {
  0%,
  100% {
    opacity: 0.2;
  }

  50% {
    opacity: 0.9;
  }
}
</style>
