<script setup lang="ts">
// 镜像上的录制/物理触摸落点：短 TTL、只读、不接收指针事件。
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

import type { LiveMarker } from '@/stores/liveMarkers'
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    markers: LiveMarker[]
    viewBox: string
    target?: HTMLCanvasElement | null
  }>(),
  { target: null },
)
const markerRadius = computed(() => {
  const height = Number(props.viewBox.split(' ')[3]) || 2400
  return Math.max(18, height * 0.015)
})
const labelSize = computed(() => {
  const height = Number(props.viewBox.split(' ')[3]) || 2400
  return Math.max(28, height * 0.026)
})

const svgRef = ref<SVGSVGElement | null>(null)
let canvas: HTMLCanvasElement | null = null
let observer: ResizeObserver | null = null

function refreshLayout(): void {
  const svg = svgRef.value
  const stage = svg?.parentElement
  if (!svg || !stage || !canvas) return
  const stageRect = stage.getBoundingClientRect()
  const targetRect = canvas.getBoundingClientRect()
  const width = canvas.clientWidth
  const height = canvas.clientHeight
  if (width <= 0 || height <= 0) {
    svg.style.display = 'none'
    return
  }
  svg.style.display = 'block'
  svg.style.left = `${targetRect.left - stageRect.left - stage.clientLeft}px`
  svg.style.top = `${targetRect.top - stageRect.top - stage.clientTop}px`
  svg.style.width = `${width}px`
  svg.style.height = `${height}px`
}

function bindTarget(target: HTMLCanvasElement | null): void {
  observer?.disconnect()
  observer = null
  canvas = target
  if (!target) return
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(() => refreshLayout())
    observer.observe(target)
  }
  refreshLayout()
}

onMounted(() => {
  bindTarget(props.target)
  window.addEventListener('resize', refreshLayout)
})

watch(() => props.target, (target) => bindTarget(target))

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
  window.removeEventListener('resize', refreshLayout)
})
</script>

<template>
  <svg ref="svgRef" class="live-markers" :viewBox="props.viewBox" preserveAspectRatio="none" aria-hidden="true">
    <g v-for="marker in props.markers" :key="marker.id" class="live-marker">
      <line
        v-if="marker.from && marker.to"
        class="marker-line"
        :x1="marker.from.x"
        :y1="marker.from.y"
        :x2="marker.to.x"
        :y2="marker.to.y"
      />
      <circle
        v-if="marker.to || marker.x !== undefined"
        class="marker-dot"
        :cx="marker.to?.x ?? marker.x ?? 0"
        :cy="marker.to?.y ?? marker.y ?? 0"
        :r="markerRadius"
      />
      <text
        v-if="marker.to || marker.x !== undefined"
        class="marker-label"
        :x="(marker.to?.x ?? marker.x ?? 0) + markerRadius * 1.4"
        :y="marker.to?.y ?? marker.y ?? 0"
        :font-size="labelSize"
      >{{ marker.label }}</text>
    </g>
  </svg>
</template>



<style scoped>
.live-markers {
  position: absolute;
  z-index: 2;
  overflow: visible;
  pointer-events: none;
}

.marker-dot {
  fill: rgba(244, 114, 182, 0.35);
  stroke: #f472b6;
  stroke-width: 2;
  vector-effect: non-scaling-stroke;
}

.marker-line {
  stroke: rgba(244, 114, 182, 0.85);
  stroke-width: 2;
  vector-effect: non-scaling-stroke;
}

.marker-label {
  fill: #fbcfe8;
  font-weight: 600;
  paint-order: stroke;
  stroke: rgba(15, 23, 42, 0.8);
  stroke-width: 4px;
}
</style>
