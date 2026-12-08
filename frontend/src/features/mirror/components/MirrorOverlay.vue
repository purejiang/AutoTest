<script setup lang="ts">
// 镜像上的层级叠加层：只画框和标签，不注入任何输入。
// 坐标直接用设备当前显示方向像素，viewBox 取 crop 矩形，因此旋转/crop/缩放都由 SVG 自动对齐。
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

export interface MirrorOverlayBox {
  key: string
  label: string
  x1: number
  y1: number
  x2: number
  y2: number
  clickable?: boolean
  visible?: boolean
  depth?: number
}

const props = withDefaults(
  defineProps<{
    boxes: MirrorOverlayBox[]
    viewBox: string
    selectedKey?: string | null
    hoveredKey?: string | null
    /** 允许鼠标/触控选择框；关闭时整层不接收指针事件。 */
    interactive?: boolean
    /** 需要对齐的镜像 canvas（与 TouchEffectOverlay 同一套定位）。 */
    target?: HTMLCanvasElement | null
  }>(),
  { selectedKey: null, hoveredKey: null, interactive: true, target: null },
)

const emit = defineEmits<{
  hover: [key: string | null]
  select: [key: string]
  pointer: [payload: { clientX: number; clientY: number; type: 'move' | 'click' }]
}>()

const overlayRef = ref<SVGSVGElement | null>(null)
let mirrored: HTMLCanvasElement | null = null
let observer: ResizeObserver | null = null
let windowBound = false

function refreshLayout(): void {
  const overlay = overlayRef.value
  const stage = overlay?.parentElement
  if (!overlay || !stage || !mirrored) return
  const stageRect = stage.getBoundingClientRect()
  const targetRect = mirrored.getBoundingClientRect()
  const width = mirrored.clientWidth
  const height = mirrored.clientHeight
  if (width <= 0 || height <= 0) {
    overlay.style.display = 'none'
    return
  }
  overlay.style.display = 'block'
  overlay.style.left = `${targetRect.left - stageRect.left - stage.clientLeft}px`
  overlay.style.top = `${targetRect.top - stageRect.top - stage.clientTop}px`
  overlay.style.width = `${width}px`
  overlay.style.height = `${height}px`
}

function bindTarget(target: HTMLCanvasElement | null): void {
  observer?.disconnect()
  observer = null
  mirrored = target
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
  windowBound = true
})

watch(() => props.target, (target) => bindTarget(target))

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
  if (windowBound) window.removeEventListener('resize', refreshLayout)
})

const drawable = computed(() =>
  props.boxes.filter((box) => box.x2 > box.x1 && box.y2 > box.y1 && box.visible !== false),
)

function width(box: MirrorOverlayBox): number {
  return box.x2 - box.x1
}

function height(box: MirrorOverlayBox): number {
  return box.y2 - box.y1
}

function labelPosition(box: MirrorOverlayBox): { x: number; y: number } {
  return { x: box.x1 + 2, y: Math.max(box.y1 - 3, 10) }
}

function emitPointer(event: PointerEvent | MouseEvent, type: 'move' | 'click'): void {
  if (!props.interactive) return
  emit('pointer', { clientX: event.clientX, clientY: event.clientY, type })
}

function onBoxClick(box: MirrorOverlayBox, event: MouseEvent): void {
  if (!props.interactive) return
  emit('select', box.key)
  emitPointer(event, 'click')
}
</script>

<template>
  <svg
    ref="overlayRef"
    class="mirror-overlay"
    :class="{ interactive: props.interactive }"
    :viewBox="props.viewBox"
    preserveAspectRatio="none"
    aria-hidden="true"
  >
    <g v-for="box in drawable" :key="box.key">
      <rect
        class="overlay-box"
        :class="{
          selected: box.key === props.selectedKey,
          hovered: box.key === props.hoveredKey,
          clickable: box.clickable,
          nested: (box.depth ?? 0) > 0,
        }"
        :x="box.x1"
        :y="box.y1"
        :width="width(box)"
        :height="height(box)"
        :data-key="box.key"
        @pointerenter="props.interactive && emit('hover', box.key)"
        @pointerleave="props.interactive && emit('hover', null)"
        @pointermove.stop="emitPointer($event, 'move')"
        @click.stop="onBoxClick(box, $event)"
      />
      <text
        v-if="box.key === props.selectedKey || box.key === props.hoveredKey"
        class="overlay-label"
        :x="labelPosition(box).x"
        :y="labelPosition(box).y"
      >
        {{ box.label }}
      </text>
    </g>
  </svg>
</template>

<style scoped>
.mirror-overlay {
  position: absolute;
  z-index: 3;
  overflow: visible;
  pointer-events: none;
}

.overlay-box {
  fill: rgba(146, 131, 247, 0.03);
  stroke: rgba(146, 131, 247, 0.42);
  stroke-width: 1;
  vector-effect: non-scaling-stroke;
  pointer-events: none;
  cursor: default;
}

.mirror-overlay.interactive .overlay-box {
  pointer-events: auto;
  cursor: crosshair;
}

.overlay-box.clickable {
  stroke: rgba(34, 197, 94, 0.5);
}

.overlay-box.nested {
  stroke-dasharray: 4 3;
}

.overlay-box.hovered {
  fill: rgba(146, 131, 247, 0.12);
  stroke: rgba(146, 131, 247, 0.95);
  stroke-width: 1.5;
}

.overlay-box.selected {
  fill: rgba(146, 131, 247, 0.2);
  stroke: rgba(146, 131, 247, 0.98);
  stroke-width: 2;
  stroke-dasharray: none;
}

.overlay-label {
  fill: #fff;
  font-size: 10px;
  font-weight: 600;
  paint-order: stroke;
  stroke: rgba(15, 23, 42, 0.75);
  stroke-width: 3px;
  pointer-events: none;
}
</style>
