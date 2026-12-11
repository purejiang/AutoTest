<script setup lang="ts">
// 层级画框层（唯一实现）：控制台镜像与「从截图选择」共用，只画框 / 标签 / 十字线，不注入输入。
// 坐标直接用设备当前显示方向像素，viewBox 由调用方传入，缩放 / 旋转 / crop 都交给 SVG 自动对齐。
// target 有值时把 svg 绝对定位对齐到该元素（canvas / 截图 img），不传时铺满父容器（父容器需 position: relative）。
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { depthColor } from './lib/hierarchy'

export interface HierarchyOverlayBox {
  key: string
  /** 标签文案（labelMode 需要时由调用方用 labelOf 等生成）。 */
  label?: string
  x: number
  y: number
  width: number
  height: number
  depth: number
  clickable?: boolean
  visible?: boolean
}

const props = withDefaults(
  defineProps<{
    boxes: HierarchyOverlayBox[]
    viewBox: string
    /** 需要对齐的元素（镜像 canvas / 截图 img）；null 时铺满父容器。 */
    target?: HTMLElement | null
    selectedKey?: string | null
    hoveredKey?: string | null
    /** 标签显示策略：不显示 / 只显示选中与悬停 / 全部（受 maxLabels 限制）。 */
    labelMode?: 'none' | 'selected' | 'all'
    maxLabels?: number
    /** 命中十字线（viewBox 坐标）。 */
    crosshair?: { x: number; y: number } | null
    /** 允许指针选择框；关闭时整层不接收指针事件。 */
    interactive?: boolean
    /** 按层级深度上色（关闭时统一用 --accent）。 */
    depthColors?: boolean
  }>(),
  {
    target: null,
    selectedKey: null,
    hoveredKey: null,
    labelMode: 'selected',
    maxLabels: 200,
    crosshair: null,
    interactive: true,
    depthColors: true,
  },
)

const emit = defineEmits<{
  hover: [key: string | null]
  select: [key: string, event: MouseEvent]
  pointer: [payload: { clientX: number; clientY: number; type: 'move' | 'click' }]
}>()

// ---------------------------------------------------------------- target 对齐

const overlayRef = ref<SVGSVGElement | null>(null)
/** 画出区域在屏幕上的高度，用来把标签字号换算成 viewBox 用户单位（保证屏幕上约 10px）。 */
const renderedSize = ref<{ width: number; height: number }>({ width: 0, height: 0 })
let mirrored: HTMLElement | null = null
let observer: ResizeObserver | null = null
let windowBound = false

function setRenderedSize(width: number, height: number): void {
  if (renderedSize.value.width === width && renderedSize.value.height === height) return
  renderedSize.value = { width, height }
}

function resetTargetStyle(overlay: SVGSVGElement): void {
  overlay.style.display = ''
  overlay.style.left = ''
  overlay.style.top = ''
  overlay.style.width = ''
  overlay.style.height = ''
}

function refreshLayout(): void {
  const overlay = overlayRef.value
  if (!overlay) return
  const stage = overlay.parentElement
  if (!stage) return
  if (!mirrored) {
    // 没有 target：交给 CSS 的 inset:0 / 100% 铺满父容器。
    resetTargetStyle(overlay)
    setRenderedSize(stage.clientWidth, stage.clientHeight)
    return
  }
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
  setRenderedSize(width, height)
}

function bindTarget(target: HTMLElement | null): void {
  observer?.disconnect()
  observer = null
  mirrored = target
  if (!target) {
    refreshLayout()
    return
  }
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

watch(
  () => props.target,
  (target) => bindTarget(target),
)

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
  if (windowBound) window.removeEventListener('resize', refreshLayout)
})

// ---------------------------------------------------------------- 画框

const drawable = computed(() =>
  props.boxes.filter((box) => box.width > 0 && box.height > 0),
)

const viewSize = computed(() => {
  const parts = props.viewBox.trim().split(/[\s,]+/).map(Number)
  const width = Number.isFinite(parts[2]) && parts[2] > 0 ? parts[2] : 1
  const height = Number.isFinite(parts[3]) && parts[3] > 0 ? parts[3] : 1
  return { width, height }
})

/** 标签字号换算到 viewBox 用户单位：屏幕上始终约 10px。 */
const labelFontSize = computed(() => {
  const viewHeight = viewSize.value.height
  const renderedHeight = renderedSize.value.height
  if (viewHeight <= 0 || renderedHeight <= 0) return 10
  return Math.min(Math.max((10 * viewHeight) / renderedHeight, 10), viewHeight / 6)
})

const labelBoxes = computed(() => {
  if (props.labelMode === 'none') return []
  const candidates = drawable.value.filter((box) => Boolean(box.label))
  if (props.labelMode === 'selected') {
    return candidates.filter(
      (box) => box.key === props.selectedKey || box.key === props.hoveredKey,
    )
  }
  return candidates.filter((box) => box.visible !== false).slice(0, Math.max(0, props.maxLabels))
})

function isSelected(box: HierarchyOverlayBox): boolean {
  return box.key === props.selectedKey
}

function isHovered(box: HierarchyOverlayBox): boolean {
  return box.key === props.hoveredKey
}

function strokeOf(box: HierarchyOverlayBox): string {
  return props.depthColors ? depthColor(box.depth) : 'var(--accent)'
}

function strokeOpacityOf(box: HierarchyOverlayBox): number {
  if (box.visible === false) return 0.2
  return box.clickable ? 0.9 : 0.42
}

function fillOf(box: HierarchyOverlayBox): string {
  if (!box.clickable) return 'none'
  return strokeOf(box)
}

function labelPosition(box: HierarchyOverlayBox): { x: number; y: number } {
  const fontSize = labelFontSize.value
  return {
    x: box.x + Math.max(2, fontSize * 0.3),
    y: Math.max(box.y - Math.max(3, fontSize * 0.3), fontSize),
  }
}

// ---------------------------------------------------------------- 指针事件

function emitPointer(event: PointerEvent | MouseEvent, type: 'move' | 'click'): void {
  if (!props.interactive) return
  emit('pointer', { clientX: event.clientX, clientY: event.clientY, type })
}

function onBoxClick(box: HierarchyOverlayBox, event: MouseEvent): void {
  if (!props.interactive) return
  emit('select', box.key, event)
  emitPointer(event, 'click')
}
</script>

<template>
  <svg
    ref="overlayRef"
    class="hierarchy-overlay"
    :class="{ interactive: props.interactive, 'is-filling': !props.target }"
    :viewBox="props.viewBox"
    preserveAspectRatio="none"
    aria-hidden="true"
  >
    <rect
      v-for="box in drawable"
      :key="box.key"
      v-memo="[
        box.x,
        box.y,
        box.width,
        box.height,
        box.depth,
        box.clickable,
        box.visible,
        props.depthColors,
        isSelected(box),
        isHovered(box),
      ]"
      class="overlay-box"
      :class="{
        selected: isSelected(box),
        hovered: isHovered(box),
        clickable: box.clickable,
        nested: box.depth > 0,
        invisible: box.visible === false,
      }"
      :x="box.x"
      :y="box.y"
      :width="box.width"
      :height="box.height"
      :data-key="box.key"
      :stroke="strokeOf(box)"
      :stroke-opacity="strokeOpacityOf(box)"
      :fill="fillOf(box)"
      :fill-opacity="box.clickable ? 0.07 : 0"
      stroke-width="1"
      vector-effect="non-scaling-stroke"
      @pointerenter="props.interactive && emit('hover', box.key)"
      @pointerleave="props.interactive && emit('hover', null)"
      @pointermove.stop="emitPointer($event, 'move')"
      @click.stop="onBoxClick(box, $event)"
    />
    <template v-if="props.crosshair">
      <line
        class="overlay-crosshair"
        :x1="props.crosshair.x"
        :y1="0"
        :x2="props.crosshair.x"
        :y2="viewSize.height"
      />
      <line
        class="overlay-crosshair"
        :x1="0"
        :y1="props.crosshair.y"
        :x2="viewSize.width"
        :y2="props.crosshair.y"
      />
    </template>
    <text
      v-for="box in labelBoxes"
      :key="`label-${box.key}`"
      class="overlay-label"
      :x="labelPosition(box).x"
      :y="labelPosition(box).y"
      :font-size="labelFontSize"
      :stroke-width="labelFontSize * 0.3"
    >
      {{ box.label }}
    </text>
  </svg>
</template>

<style scoped>
.hierarchy-overlay {
  position: absolute;
  z-index: 3;
  overflow: visible;
  pointer-events: none;
}

/* 没有 target 时铺满父容器（镜像台 / 截图舞台都是 position: relative）。 */
.hierarchy-overlay.is-filling {
  inset: 0;
  width: 100%;
  height: 100%;
}

.overlay-box {
  stroke-width: 1;
  vector-effect: non-scaling-stroke;
  pointer-events: none;
  cursor: default;
}

.hierarchy-overlay.interactive .overlay-box {
  pointer-events: auto;
  cursor: crosshair;
}

.overlay-box.nested {
  stroke-dasharray: 4 3;
}

/* 不可见节点只画淡框作参考，不参与悬停命中。 */
.overlay-box.invisible {
  pointer-events: none;
}

/* hovered / selected 统一用强调色加粗；selected 在 hovered 之后声明，同时命中时以它为准。 */
.overlay-box.hovered {
  stroke: var(--accent);
  stroke-opacity: 1;
  fill: var(--accent);
  fill-opacity: 0.1;
  stroke-width: 1.5;
}

.overlay-box.selected {
  stroke: var(--accent);
  stroke-opacity: 1;
  fill: var(--accent);
  fill-opacity: 0.18;
  stroke-width: 2.5;
  stroke-dasharray: none;
}

.overlay-crosshair {
  stroke: var(--accent);
  stroke-opacity: 0.55;
  stroke-width: 1;
  stroke-dasharray: 4 4;
  vector-effect: non-scaling-stroke;
  pointer-events: none;
}

/* 标签压在任意截图/镜像上：用 token 的正文色 + 容器底色描边，深浅主题都成立。 */
.overlay-label {
  fill: var(--ink);
  font-weight: 600;
  paint-order: stroke;
  stroke: var(--surface);
  pointer-events: none;
}
</style>
