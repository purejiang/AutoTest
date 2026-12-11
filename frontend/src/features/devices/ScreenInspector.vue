<script setup lang="ts">
// 截图舞台：当前屏幕截图 + 层级叠加框 + 悬停信息浮层 + 命中十字线 + 选中框。
// 画框与悬停信息卡由 devices/HierarchyOverlay、HierarchyNodeTooltip 统一渲染
// （与控制台镜像层级的画框是同一套实现），本组件只负责截图坐标换算与命中测试。
// 只做「展示 + 命中测试 + 交互事件」；选中 / 深度 / 只看可点击 / 拾取结果由编排方持有
// （控制台的镜像卡片、脚本编辑器的 TargetPickerDialog），本组件不再带层级树。
//
// 坐标系：screencap 与 uiautomator 同坐标系，默认 1:1；仅当层级范围超出截图尺寸时按比例缩放。
import { computed, onBeforeUnmount, ref, watch } from 'vue'

import Notice from '@/components/Notice.vue'
import SignalIcon from '@/components/SignalIcon.vue'
import type { HierarchyNode } from '@/types/api'

import HierarchyNodeTooltip from './HierarchyNodeTooltip.vue'
import HierarchyOverlay, { type HierarchyOverlayBox } from './HierarchyOverlay.vue'
import {
  buildInspectorTree,
  chainAt,
  computeScale,
  labelOf,
  nodesWithinDepth,
  recommendNode,
  scaledBox,
  shortClass,
  tipRows,
  type InspectorNode,
} from './lib/hierarchy'

const props = withDefaults(
  defineProps<{
    /** 当前层级根节点（后端 /hierarchy 的 node）。 */
    root: HierarchyNode | null
    /** 截图 objectURL。 */
    imageUrl: string | null
    loading?: boolean
    /** 已格式化的错误文案（describeApiError 的结果）。 */
    error?: string | null
    /** 后端本次 dump 层级耗时（ms），用于状态行显示。 */
    hierarchyMs?: number | null
    /** 当前选中节点 key（由编排方持有，层级面板与图联动）。 */
    selectedKey?: string | null
    /** 当前悬停节点 key（层级面板悬停时高亮图上对应的框）。 */
    hoverKey?: string | null
    /** 叠加框最多画到第几层（默认全部）。 */
    depth?: number
    /** 只画可点击节点的框。 */
    onlyClickable?: boolean
    /** 当前拾取模式：只影响状态行提示；点击一律同时发出 select 与 pick-point。 */
    pickMode: 'element' | 'point'
  }>(),
  {
    loading: false,
    error: null,
    hierarchyMs: null,
    selectedKey: null,
    hoverKey: null,
    depth: Number.POSITIVE_INFINITY,
    onlyClickable: false,
  },
)

const emit = defineEmits<{
  refresh: []
  hover: [key: string | null]
  /** 点击截图时按祖先链推荐的节点；没有可回填节点时为 null。 */
  select: [key: string | null]
  /** 点击截图的位置（设备坐标，已按截图/层级比例换算）。 */
  'pick-point': [point: { x: number; y: number }]
}>()

const MAX_OVERLAY_BOXES = 3000

// ---------------------------------------------------------------- 层级数据

const tree = computed(() => buildInspectorTree(props.root))

const filteredNodes = computed(() => {
  const list = nodesWithinDepth(tree.value, Math.min(props.depth, tree.value.maxDepth))
  return props.onlyClickable ? list.filter((item) => item.node.clickable) : list
})

const truncated = computed(() => filteredNodes.value.length > MAX_OVERLAY_BOXES)

// ---------------------------------------------------------------- 截图尺寸 / 比例

const canvasRef = ref<HTMLDivElement | null>(null)
const imageRef = ref<HTMLImageElement | null>(null)
const pngWidth = ref(0)
const pngHeight = ref(0)

const scale = computed(() => computeScale(tree.value, pngWidth.value, pngHeight.value))

function resetInteraction(): void {
  pointer.value = null
  imageHover.value = null
  crosshair.value = null
}

function onImageLoad(event: Event): void {
  const image = event.target as HTMLImageElement
  pngWidth.value = image.naturalWidth || 0
  pngHeight.value = image.naturalHeight || 0
  resetInteraction()
}

watch(
  () => props.imageUrl,
  () => {
    pngWidth.value = 0
    pngHeight.value = 0
    resetInteraction()
  },
)

// 层级变化（刷新 / 换设备）后旧选中与拾取位置已经失效。
watch(tree, () => {
  resetInteraction()
})

// ---------------------------------------------------------------- 叠加框

const overlayBoxes = computed<HierarchyOverlayBox[]>(() => {
  const out: HierarchyOverlayBox[] = []
  const current = scale.value
  for (const item of filteredNodes.value) {
    const box = scaledBox(item.node, current)
    if (box.width <= 0 || box.height <= 0) continue
    out.push({
      key: item.key,
      label: labelOf(item.node, 48),
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      depth: item.depth,
      clickable: item.node.clickable,
      visible: item.node.visible,
    })
    if (out.length >= MAX_OVERLAY_BOXES) break
  }
  return out
})

// ---------------------------------------------------------------- 悬停 / 选中

interface InspectorPointer {
  /** 截图坐标（已按缩放比例换算）。 */
  x: number
  y: number
  /** 相对截图舞台左上角的像素坐标。 */
  px: number
  py: number
  /** 指针屏幕坐标（悬停信息卡定位用）。 */
  clientX: number
  clientY: number
}

const pointer = ref<InspectorPointer | null>(null)
const imageHover = ref<InspectorNode | null>(null)
/** 最近一次点击的位置（截图坐标），画命中十字线用。 */
const crosshair = ref<{ x: number; y: number } | null>(null)

// 图内悬停优先；没有时用外部悬停（从层级面板悬停某一行时图上高亮对应的框）。
const activeHoverKey = computed<string | null>(() => imageHover.value?.key ?? props.hoverKey ?? null)

const tipNode = computed<InspectorNode | null>(() => imageHover.value)
const tipPointer = computed<{ clientX: number; clientY: number } | null>(() =>
  pointer.value ? { clientX: pointer.value.clientX, clientY: pointer.value.clientY } : null,
)
const tipNodeTitle = computed(() => (tipNode.value ? shortClass(tipNode.value.node.class_name) : ''))
const tipNodeRows = computed(() =>
  tipNode.value ? tipRows(tipNode.value.node, tipNode.value.order) : [],
)

// rAF 节流：pointermove 高频，命中测试放在下一帧只算一次。
let rafId = 0
let pendingPoint: InspectorPointer | null = null

function imagePointFromEvent(event: MouseEvent | PointerEvent): InspectorPointer | null {
  const el = canvasRef.value
  if (!el || pngWidth.value <= 0 || pngHeight.value <= 0) return null
  const rect = el.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return null
  const px = event.clientX - rect.left
  const py = event.clientY - rect.top
  return {
    x: (px / rect.width) * pngWidth.value,
    y: (py / rect.height) * pngHeight.value,
    px,
    py,
    clientX: event.clientX,
    clientY: event.clientY,
  }
}

function applyPendingHover(): void {
  rafId = 0
  const point = pendingPoint
  pendingPoint = null
  if (!point) return
  pointer.value = point
  const chain = chainAt(tree.value, point.x, point.y)
  imageHover.value = chain.length > 0 ? chain[chain.length - 1] : null
  emit('hover', imageHover.value?.key ?? null)
}

function onPointerMove(event: PointerEvent): void {
  const point = imagePointFromEvent(event)
  if (!point) return
  pendingPoint = point
  if (!rafId) rafId = requestAnimationFrame(applyPendingHover)
}

function onPointerLeave(): void {
  if (rafId) {
    cancelAnimationFrame(rafId)
    rafId = 0
  }
  pendingPoint = null
  pointer.value = null
  imageHover.value = null
  emit('hover', null)
}

onBeforeUnmount(() => {
  if (rafId) cancelAnimationFrame(rafId)
})

/** 设备坐标 = 截图坐标 / 缩放比例（与后端回放时的换算一致）。 */
function devicePointOf(point: { x: number; y: number }): { x: number; y: number } {
  const sx = scale.value.sx || 1
  const sy = scale.value.sy || 1
  return { x: Math.round(point.x / sx), y: Math.round(point.y / sy) }
}

// 点击一律同时发出「推荐的层级节点」和「设备坐标」：元素模式用前者，坐标模式用后者。
function onOverlayClick(event: MouseEvent): void {
  const point = imagePointFromEvent(event)
  if (!point) return
  crosshair.value = { x: point.x, y: point.y }
  const chain = chainAt(tree.value, point.x, point.y)
  const recommended = recommendNode(chain)
  emit('select', recommended?.key ?? null)
  emit('pick-point', devicePointOf(point))
}

const pointerDevice = computed(() => (pointer.value ? devicePointOf(pointer.value) : null))

/** 截图原始像素尺寸（未加载时为 null），供编排方按「截图尺寸 / scale」还原源设备分辨率。 */
const screenshotSize = computed<[number, number] | null>(() =>
  pngWidth.value > 0 && pngHeight.value > 0 ? [pngWidth.value, pngHeight.value] : null,
)

defineExpose({ screenshotSize })

const statusLine = computed(() => {
  if (pngWidth.value <= 0) return props.error ? '截图不可用' : '截图加载中…'
  const parts = [`截图 ${pngWidth.value}×${pngHeight.value}`]
  if (tree.value.nodeCount > 0) {
    parts.push(`${tree.value.nodeCount} 节点`, `最深 ${tree.value.maxDepth} 层`)
    if (props.hierarchyMs !== null && props.hierarchyMs !== undefined) {
      parts.push(`层级 ${props.hierarchyMs}ms`)
    }
  }
  if (truncated.value) parts.push(`框过多，只绘制前 ${MAX_OVERLAY_BOXES} 个`)
  return parts.join(' · ')
})

const modeHint = computed(() =>
  props.pickMode === 'point' ? '单击截图选择坐标位置' : '单击截图选择元素 · 悬停查看节点信息',
)
</script>

<template>
  <div class="screen-inspector">
    <section class="inspector-stage">
      <Notice v-if="error" severity="danger" title="截图 / 层级获取失败">
        {{ error }}
      </Notice>
      <el-skeleton v-else-if="!imageUrl && loading" :rows="6" animated />
      <el-empty v-else-if="!imageUrl" description="暂无截图" :image-size="64" />
      <div
        v-else
        ref="canvasRef"
        class="inspector-canvas"
        @pointermove="onPointerMove"
        @pointerleave="onPointerLeave"
        @click="onOverlayClick"
      >
        <img
          ref="imageRef"
          :src="imageUrl"
          alt="当前设备屏幕截图"
          draggable="false"
          @load="onImageLoad"
        />
        <HierarchyOverlay
          v-if="pngWidth > 0 && pngHeight > 0"
          :boxes="overlayBoxes"
          :view-box="`0 0 ${pngWidth} ${pngHeight}`"
          :target="imageRef"
          :selected-key="props.selectedKey"
          :hovered-key="activeHoverKey"
          :crosshair="crosshair"
          :interactive="false"
          label-mode="selected"
          :depth-colors="true"
        />
        <HierarchyNodeTooltip
          v-if="tipNode && tipPointer"
          :rows="tipNodeRows"
          :title="tipNodeTitle"
          :depth="tipNode?.depth ?? null"
          :pointer="tipPointer"
          :container="canvasRef"
        />
      </div>
    </section>

    <div class="inspector-status">
      <span>{{ statusLine }}</span>
      <span v-if="pointerDevice" class="status-point"
        >· ({{ pointerDevice.x }}, {{ pointerDevice.y }})</span
      >
      <span v-else-if="pngWidth > 0" class="muted">· {{ modeHint }}</span>
      <span class="spacer" />
      <button
        type="button"
        class="inspector-refresh"
        title="刷新截图与层级"
        aria-label="刷新截图与层级"
        :disabled="loading"
        @click="emit('refresh')"
      >
        <SignalIcon name="refresh" :size="12" :class="{ 'is-spinning': loading }" />
        刷新
      </button>
    </div>
  </div>
</template>

<style scoped>
.screen-inspector {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  min-height: 0;
  height: 100%;
}

.inspector-stage {
  display: flex;
  align-items: flex-start;
  justify-content: center;
  flex: 1;
  min-height: 180px;
  padding: 8px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-3);
  overflow: auto;
}

.inspector-canvas {
  position: relative;
  display: inline-block;
  max-width: 100%;
  overflow: hidden;
  border-radius: 4px;
  background: #000;
  box-shadow: 0 1px 3px rgb(0 0 0 / 18%);
  cursor: crosshair;
  touch-action: none;
}

.inspector-canvas img {
  display: block;
  max-width: 100%;
  /* 弹窗内舞台高度约 64vh（扣掉状态行），留出余量避免出现滚动条。 */
  max-height: 56vh;
  user-select: none;
}

.inspector-status {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: none;
  flex-wrap: wrap;
  color: var(--muted);
  font-size: 10.5px;
}

.inspector-status .spacer {
  flex: 1;
}

.status-point {
  color: var(--accent);
  font-family: var(--mono);
}

.inspector-refresh {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 6px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--muted);
  font-size: 10.5px;
  cursor: pointer;
}

.inspector-refresh:hover:not(:disabled) {
  background: var(--surface-3);
  color: var(--ink);
}

.inspector-refresh:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.is-spinning {
  animation: inspector-spin 0.8s linear infinite;
}

@keyframes inspector-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
