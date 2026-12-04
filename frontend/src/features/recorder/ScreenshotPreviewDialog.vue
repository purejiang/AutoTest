<script setup lang="ts">
// 录制事件截图大图预览：把「点击点 / 滑动起终点」画在大图上，和电话小图上的特效一致。
//
// 小图上的标记是 CSS 覆盖层（`.rec-phone-point`），element-plus 自带的大图预览只显示原图，
// 所以放大后标记就没了。这里用同一个事件坐标画 SVG 覆盖层，保证缩放到任意尺寸都看得见。
// 新录制的截图已经在落盘时烘焙了标记（payload.screenshot_annotated=true），传 annotated
// 时不再叠加，避免出现两个圈。
import { computed, onBeforeUnmount, ref, watch } from 'vue'

import type { RecordingEvent } from '@/types/api'

import { eventPathPoints } from './lib/recordingVideo'

const props = withDefaults(
  defineProps<{
    open: boolean
    url: string | null
    event: RecordingEvent | null
    /** 事件坐标空间（设备像素）：meta.screen / 视频分段尺寸。 */
    screen: { width: number; height: number } | null
    /** 截图本身已烘焙标记（新录制）：不再叠加覆盖层。 */
    annotated?: boolean
    /** 截图比本次操作早多少毫秒（操作前采样帧）。 */
    ageMs?: number | null
  }>(),
  { annotated: false, ageMs: null },
)

const emit = defineEmits<{ close: [] }>()

const natural = ref({ width: 0, height: 0 })
const imageEl = ref<HTMLImageElement | null>(null)

const screenWidth = computed(() => props.screen?.width ?? 0)
const screenHeight = computed(() => props.screen?.height ?? 0)

/** 截图原图尺寸（设备像素）；拿不到自然尺寸时退回事件坐标空间。 */
const canvas = computed(() => {
  const width = natural.value.width || screenWidth.value
  const height = natural.value.height || screenHeight.value
  return width > 0 && height > 0 ? { width, height } : null
})

/** 事件像素 → 截图原图像素（截图被缩放时按比例折算）。 */
function toCanvas(point: { x: number; y: number }): { x: number; y: number } {
  const size = canvas.value
  if (!size || screenWidth.value <= 0 || screenHeight.value <= 0) return point
  return {
    x: (point.x / screenWidth.value) * size.width,
    y: (point.y / screenHeight.value) * size.height,
  }
}

const radius = computed(() => (canvas.value ? Math.max(18, canvas.value.height * 0.028) : 24))

const marks = computed(() => {
  if (props.annotated || !props.event || !canvas.value) return { points: [], line: null }
  const points = eventPathPoints(props.event)
  if (points.length === 0) return { points: [], line: null }
  const kind = String(props.event.kind || '').toLowerCase()
  if (kind === 'swipe' || kind === 'drag') {
    const start = toCanvas(points[0])
    const end = toCanvas(points[points.length - 1])
    return {
      points: [
        { ...start, tone: 'tap' },
        { ...end, tone: 'end' },
      ],
      line: { from: start, to: end },
    }
  }
  return { points: [{ ...toCanvas(points[0]), tone: 'tap' }], line: null }
})

const title = computed(() => (props.event ? `#${props.event.seq} · ${props.event.kind}` : '截图'))

const ageText = computed(() => {
  const age = props.ageMs
  if (typeof age !== 'number' || !Number.isFinite(age) || age < 0) return null
  return age < 150 ? '近实时' : `早 ${(age / 1000).toFixed(1)}s`
})

watch(
  () => props.url,
  () => {
    natural.value = { width: 0, height: 0 }
  },
)

function onImageLoad(): void {
  const image = imageEl.value
  if (!image) return
  natural.value = { width: image.naturalWidth, height: image.naturalHeight }
}

function close(): void {
  emit('close')
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') close()
}

watch(
  () => props.open,
  (open) => {
    if (typeof window === 'undefined') return
    if (open) window.addEventListener('keydown', onKeydown)
    else window.removeEventListener('keydown', onKeydown)
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <Teleport to="body">
    <div v-if="open && url" class="shot-preview" role="dialog" aria-modal="true" @click.self="close">
      <div class="shot-preview-panel">
        <div class="shot-preview-head">
          <span class="mono">{{ title }}</span>
          <button type="button" class="shot-preview-close" aria-label="关闭" @click="close">×</button>
        </div>
        <div class="shot-preview-body">
          <div class="shot-preview-stage" :style="canvas ? { aspectRatio: `${canvas.width} / ${canvas.height}` } : undefined">
            <img ref="imageEl" :src="url" :alt="title" class="shot-preview-img" @load="onImageLoad" />
            <svg
              v-if="canvas"
              class="shot-preview-marks"
              :viewBox="`0 0 ${canvas.width} ${canvas.height}`"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <line
                v-if="marks.line"
                :x1="marks.line.from.x"
                :y1="marks.line.from.y"
                :x2="marks.line.to.x"
                :y2="marks.line.to.y"
                class="mark-line-halo"
              />
              <line
                v-if="marks.line"
                :x1="marks.line.from.x"
                :y1="marks.line.from.y"
                :x2="marks.line.to.x"
                :y2="marks.line.to.y"
                class="mark-line"
              />
              <g v-for="(mark, index) in marks.points" :key="index">
                <circle :cx="mark.x" :cy="mark.y" :r="radius + 4" class="mark-halo" />
                <circle :cx="mark.x" :cy="mark.y" :r="radius" class="mark-ring" :class="`tone-${mark.tone}`" />
                <line
                  :x1="mark.x - radius - 12"
                  :y1="mark.y"
                  :x2="mark.x - radius / 4"
                  :y2="mark.y"
                  class="mark-arm"
                />
                <line
                  :x1="mark.x + radius / 4"
                  :y1="mark.y"
                  :x2="mark.x + radius + 12"
                  :y2="mark.y"
                  class="mark-arm"
                />
                <line
                  :x1="mark.x"
                  :y1="mark.y - radius - 12"
                  :x2="mark.x"
                  :y2="mark.y - radius / 4"
                  class="mark-arm"
                />
                <line
                  :x1="mark.x"
                  :y1="mark.y + radius / 4"
                  :x2="mark.x"
                  :y2="mark.y + radius + 12"
                  class="mark-arm"
                />
                <circle :cx="mark.x" :cy="mark.y" :r="Math.max(2, radius / 7)" class="mark-dot" :class="`tone-${mark.tone}`" />
              </g>
            </svg>
          </div>
        </div>
        <div class="shot-preview-foot">
          点击空白处或按 Esc 关闭
          <template v-if="ageText">
            · 截图是操作前采样帧（{{ ageText }}），不是点击瞬间；精确画面请用视频定位
          </template>
          <template v-else>· 坐标来自录制事件，与电话小图一致</template>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.shot-preview {
  position: fixed;
  inset: 0;
  z-index: 3000;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(4, 6, 9, 0.82);
  backdrop-filter: blur(2px);
}

.shot-preview-panel {
  display: flex;
  max-width: min(96vw, 560px);
  max-height: 94vh;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--panel);
  box-shadow: 0 24px 70px -24px rgba(0, 0, 0, 0.75);
}

.shot-preview-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  border-bottom: 1px solid var(--line-soft);
  color: var(--muted);
  font-size: 12px;
}

.shot-preview-close {
  border: 0;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
  font-size: 18px;
  line-height: 1;
}

.shot-preview-close:hover {
  color: var(--text);
}

.shot-preview-body {
  display: flex;
  min-height: 0;
  align-items: center;
  justify-content: center;
  overflow: auto;
  padding: 10px;
}

.shot-preview-stage {
  position: relative;
  max-height: 80vh;
  max-width: 100%;
}

.shot-preview-img {
  display: block;
  max-height: 80vh;
  max-width: 100%;
  border-radius: 6px;
}

.shot-preview-marks {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.mark-halo {
  fill: none;
  stroke: #fff;
  stroke-width: 6;
}

.mark-ring {
  fill: none;
  stroke-width: 4;
}

.mark-arm {
  stroke: #fff;
  stroke-width: 5;
}

.mark-dot {
  stroke: none;
}

.mark-ring.tone-tap {
  stroke: #ff3030;
}

.mark-dot.tone-tap {
  fill: #ff3030;
}

.mark-ring.tone-end {
  stroke: #40c4ff;
}

.mark-dot.tone-end {
  fill: #40c4ff;
}

.mark-line {
  stroke: #ff3030;
  stroke-width: 5;
}

.mark-line-halo {
  stroke: #fff;
  stroke-width: 10;
}

.shot-preview-foot {
  padding: 6px 12px 10px;
  color: var(--muted-2);
  font-size: 11px;
}
</style>
