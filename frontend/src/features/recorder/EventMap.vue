<script setup lang="ts">
// 无视频/视频不可用时的坐标示意图：按录制事件的设备像素画点/滑动线，点击可选中。
import { computed } from 'vue'

import type { RecordingEvent } from '@/types/api'

const props = withDefaults(
  defineProps<{
    events: RecordingEvent[]
    selectedSeq?: number | null
  }>(),
  { selectedSeq: null },
)

const emit = defineEmits<{ select: [seq: number] }>()

interface Mark {
  seq: number
  kind: string
  x: number
  y: number
  from?: { x: number; y: number }
  to?: { x: number; y: number }
}

function coord(value: unknown): { x: number; y: number } | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as { x?: unknown; y?: unknown }
  const x = Number(raw.x)
  const y = Number(raw.y)
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null
}

const marks = computed<Mark[]>(() => {
  return props.events.flatMap((event) => {
    const payload = event.payload
    const from = coord(payload.from)
    const to = coord(payload.to)
    if (from && to) {
      return [{ seq: event.seq, kind: event.kind, x: to.x, y: to.y, from, to }]
    }
    const point = coord(payload) ?? coord(payload.node)
    if (!point) return []
    return [{ seq: event.seq, kind: event.kind, x: point.x, y: point.y }]
  })
})

const bounds = computed(() => {
  let maxX = 1080
  let maxY = 2400
  for (const mark of marks.value) {
    maxX = Math.max(maxX, mark.x, mark.from?.x ?? 0, mark.to?.x ?? 0)
    maxY = Math.max(maxY, mark.y, mark.from?.y ?? 0, mark.to?.y ?? 0)
  }
  return { width: maxX, height: maxY }
})

const viewBox = computed(() => `0 0 ${bounds.value.width} ${bounds.value.height}`)
const markerRadius = computed(() => Math.max(24, bounds.value.height * 0.015))
const labelSize = computed(() => Math.max(36, bounds.value.height * 0.028))
</script>

<template>
  <div class="event-map">
    <div class="event-map-head">
      <strong>坐标示意</strong>
      <span class="hint">无视频回放 · 按事件坐标缩放显示</span>
    </div>
    <div v-if="marks.length === 0" class="event-map-empty">暂无可绘制坐标的事件</div>
    <svg v-else class="event-map-canvas" :viewBox="viewBox" preserveAspectRatio="xMidYMid meet">
      <rect class="map-bg" x="0" y="0" :width="bounds.width" :height="bounds.height" />
      <g v-for="mark in marks" :key="mark.seq" class="map-mark" :class="{ selected: mark.seq === selectedSeq }">
        <line
          v-if="mark.from && mark.to"
          class="map-line"
          :x1="mark.from.x"
          :y1="mark.from.y"
          :x2="mark.to.x"
          :y2="mark.to.y"
        />
        <circle class="map-dot" :cx="mark.x" :cy="mark.y" :r="markerRadius" />
        <text class="map-label" :x="mark.x + markerRadius * 1.5" :y="mark.y" :font-size="labelSize">
          #{{ mark.seq }}
        </text>
      </g>
    </svg>
    <div class="event-map-foot">
      <button
        v-for="mark in marks.slice(0, 40)"
        :key="mark.seq"
        type="button"
        class="map-chip"
        :class="{ selected: mark.seq === selectedSeq }"
        @click="emit('select', mark.seq)"
      >
        #{{ mark.seq }} {{ mark.kind }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.event-map {
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.event-map-head {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin-bottom: 5px;
  color: var(--ink);
  font-size: 11px;
}

.event-map-head .hint {
  color: var(--muted-2);
  font-size: 9.5px;
}

.event-map-canvas {
  display: block;
  width: auto;
  max-width: 100%;
  height: 300px;
  margin: 0 auto;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: #0f172a;
}

.map-bg {
  fill: #0f172a;
}

.map-dot {
  fill: rgba(56, 189, 248, 0.35);
  stroke: #38bdf8;
  stroke-width: 2;
  vector-effect: non-scaling-stroke;
}

.map-line {
  stroke: rgba(56, 189, 248, 0.75);
  stroke-width: 2;
  vector-effect: non-scaling-stroke;
}

.map-label {
  fill: #e2e8f0;
  font-size: 28px;
  font-weight: 600;
  paint-order: stroke;
  stroke: rgba(15, 23, 42, 0.8);
  stroke-width: 4px;
}

.map-mark.selected .map-dot {
  fill: rgba(245, 158, 11, 0.45);
  stroke: #f59e0b;
}

.map-mark.selected .map-line {
  stroke: #f59e0b;
}

.map-mark.selected .map-label {
  fill: #fde68a;
}

.event-map-empty {
  padding: 18px 8px;
  color: var(--muted-2);
  font-size: 10.5px;
  text-align: center;
}

.event-map-foot {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
  max-height: 58px;
  overflow-y: auto;
  margin-top: 5px;
}

.map-chip {
  padding: 2px 5px;
  border: 1px solid var(--line);
  border-radius: 4px;
  background: var(--surface-2);
  color: var(--muted);
  font-family: var(--mono);
  font-size: 9px;
  cursor: pointer;
}

.map-chip.selected {
  border-color: var(--amber);
  color: var(--amber);
}
</style>
