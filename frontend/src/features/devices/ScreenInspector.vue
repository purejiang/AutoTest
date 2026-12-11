<script setup lang="ts">
// 截图舞台：当前屏幕截图 + 层级叠加框 + 悬停信息浮层 + 命中十字线 + 选中框。
// 只做「展示 + 命中测试 + 交互事件」；选中 / 深度 / 只看可点击 / 拾取结果由编排方持有
// （控制台的镜像卡片、脚本编辑器的 TargetPickerDialog），本组件不再带层级树。
//
// 坐标系：screencap 与 uiautomator 同坐标系，默认 1:1；仅当层级范围超出截图尺寸时按比例缩放。
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import Notice from '@/components/Notice.vue'
import SignalIcon from '@/components/SignalIcon.vue'
import type { HierarchyNode } from '@/types/api'

import {
  boundsText,
  buildInspectorTree,
  chainAt,
  computeScale,
  depthColor,
  nodesWithinDepth,
  recommendNode,
  scaledBox,
  selectorText,
  shortClass,
  type InspectorNode,
} from './lib/hierarchy'
import { canonicalResourceId } from './lib/resourceId'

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
const pngWidth = ref(0)
const pngHeight = ref(0)
const displayWidth = ref(0)
const displayHeight = ref(0)

const scale = computed(() => computeScale(tree.value, pngWidth.value, pngHeight.value))

function syncDisplaySize(): void {
  const el = canvasRef.value
  if (!el) return
  displayWidth.value = el.clientWidth
  displayHeight.value = el.clientHeight
}

let resizeObserver: ResizeObserver | null = null
onMounted(() => {
  if (typeof ResizeObserver === 'undefined') return
  resizeObserver = new ResizeObserver(() => syncDisplaySize())
  if (canvasRef.value) resizeObserver.observe(canvasRef.value)
  syncDisplaySize()
})
onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  resizeObserver = null
  if (rafId) cancelAnimationFrame(rafId)
})

watch(
  () => canvasRef.value,
  (el) => {
    if (!resizeObserver) return
    resizeObserver.disconnect()
    if (el) resizeObserver.observe(el)
  },
  { flush: 'post' },
)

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
  requestAnimationFrame(syncDisplaySize)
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

interface OverlayBox {
  key: string
  x: number
  y: number
  width: number
  height: number
  depth: number
  clickable: boolean
  visible: boolean
}

const overlayBoxes = computed<OverlayBox[]>(() => {
  const out: OverlayBox[] = []
  const current = scale.value
  for (const item of filteredNodes.value) {
    const box = scaledBox(item.node, current)
    if (box.width <= 0 || box.height <= 0) continue
    out.push({
      key: item.key,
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

const pointer = ref<{ x: number; y: number; px: number; py: number } | null>(null)
const imageHover = ref<InspectorNode | null>(null)
/** 最近一次点击的位置（截图坐标），画命中十字线用。 */
const crosshair = ref<{ x: number; y: number } | null>(null)

// 图内悬停优先；没有时用外部悬停（从层级面板悬停某一行时图上高亮对应的框）。
const activeHoverKey = computed<string | null>(() => imageHover.value?.key ?? props.hoverKey ?? null)

const hoveredBox = computed(
  () => overlayBoxes.value.find((box) => box.key === activeHoverKey.value) ?? null,
)
const selectedBox = computed(() =>
  props.selectedKey
    ? (overlayBoxes.value.find((box) => box.key === props.selectedKey) ?? null)
    : null,
)

function flagsOf(node: HierarchyNode | undefined): string {
  if (!node) return ''
  const flags: string[] = []
  if (node.clickable) flags.push('可点击')
  if (!node.enabled) flags.push('禁用')
  if (!node.visible) flags.push('不可见')
  return flags.length > 0 ? flags.join(' · ') : '静态节点'
}

const tipNode = computed<InspectorNode | null>(() => imageHover.value)
const tipFlags = computed(() => flagsOf(tipNode.value?.node))

const tipStyle = computed<Record<string, string>>(() => {
  const point = pointer.value
  if (!point) return {} as Record<string, string>
  const width = displayWidth.value || 0
  const height = displayHeight.value || 0
  const maxLeft = Math.max(6, width - 340)
  const left = Math.min(Math.max(6, point.px + 14), maxLeft)
  let top = point.py + 14
  let transform = 'none'
  if (height > 0 && point.py > height * 0.55) {
    top = point.py - 14
    transform = 'translateY(-100%)'
  }
  return { left: `${left}px`, top: `${Math.max(6, top)}px`, transform }
})

// rAF 节流：pointermove 高频，命中测试放在下一帧只算一次。
let rafId = 0
let pendingPoint: { x: number; y: number; px: number; py: number } | null = null

function imagePointFromEvent(event: MouseEvent | PointerEvent): {
  x: number
  y: number
  px: number
  py: number
} | null {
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
      <div v-else ref="canvasRef" class="inspector-canvas">
        <img :src="imageUrl" alt="当前设备屏幕截图" @load="onImageLoad" />
        <svg
          v-if="pngWidth > 0 && pngHeight > 0"
          class="inspector-overlay"
          :viewBox="`0 0 ${pngWidth} ${pngHeight}`"
          preserveAspectRatio="none"
          aria-hidden="true"
          @pointermove="onPointerMove"
          @pointerleave="onPointerLeave"
          @click="onOverlayClick"
        >
          <rect
            v-for="box in overlayBoxes"
            :key="box.key"
            v-memo="[box.x, box.y, box.width, box.height, box.depth, box.visible, box.clickable]"
            :x="box.x"
            :y="box.y"
            :width="box.width"
            :height="box.height"
            :stroke="depthColor(box.depth)"
            :stroke-opacity="!box.visible ? 0.2 : box.clickable ? 0.9 : 0.42"
            :fill="box.clickable ? depthColor(box.depth) : 'none'"
            :fill-opacity="0.07"
            stroke-width="1"
            vector-effect="non-scaling-stroke"
          />
          <rect
            v-if="hoveredBox"
            :x="hoveredBox.x"
            :y="hoveredBox.y"
            :width="hoveredBox.width"
            :height="hoveredBox.height"
            stroke="var(--accent)"
            fill="var(--accent)"
            fill-opacity="0.1"
            stroke-width="2"
            vector-effect="non-scaling-stroke"
          />
          <rect
            v-if="selectedBox"
            :x="selectedBox.x"
            :y="selectedBox.y"
            :width="selectedBox.width"
            :height="selectedBox.height"
            stroke="var(--accent)"
            fill="none"
            stroke-width="2.5"
            stroke-dasharray="6 3"
            vector-effect="non-scaling-stroke"
          />
          <template v-if="crosshair">
            <line
              :x1="crosshair.x"
              :y1="0"
              :x2="crosshair.x"
              :y2="pngHeight"
              stroke="var(--accent)"
              stroke-opacity="0.55"
              stroke-width="1"
              stroke-dasharray="4 4"
              vector-effect="non-scaling-stroke"
            />
            <line
              :x1="0"
              :y1="crosshair.y"
              :x2="pngWidth"
              :y2="crosshair.y"
              stroke="var(--accent)"
              stroke-opacity="0.55"
              stroke-width="1"
              stroke-dasharray="4 4"
              vector-effect="non-scaling-stroke"
            />
          </template>
        </svg>
        <div v-if="tipNode && pointer" class="inspector-tip" :style="tipStyle">
          <div class="tip-head">
            <span class="tip-class">{{ shortClass(tipNode.node.class_name) }}</span>
            <span class="tip-depth">L{{ tipNode.depth }}</span>
          </div>
          <div class="tip-grid">
            <template v-if="tipNode.node.text">
              <span>text</span><b>{{ tipNode.node.text }}</b>
            </template>
            <template v-if="tipNode.node.resource_id">
              <span>id</span><b>{{ canonicalResourceId(tipNode.node.resource_id) }}</b>
              <template v-if="canonicalResourceId(tipNode.node.resource_id) !== tipNode.node.resource_id">
                <span>完整 id</span><b>{{ tipNode.node.resource_id }}</b>
              </template>
            </template>
            <template v-if="tipNode.node.content_desc">
              <span>desc</span><b>{{ tipNode.node.content_desc }}</b>
            </template>
            <template v-if="tipNode.node.package">
              <span>pkg</span><b>{{ tipNode.node.package }}</b>
            </template>
            <span>bounds</span><b>{{ boundsText(tipNode.node) }}</b> <span>序号</span
            ><b>#{{ tipNode.order }}</b> <span>状态</span><b>{{ tipFlags }}</b> <span>选择器</span
            ><b>{{ selectorText(tipNode.node) }}</b>
          </div>
        </div>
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
}

.inspector-canvas img {
  display: block;
  max-width: 100%;
  /* 弹窗内舞台高度约 64vh（扣掉状态行），留出余量避免出现滚动条。 */
  max-height: 56vh;
  user-select: none;
}

.inspector-overlay {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  cursor: crosshair;
  touch-action: none;
}

.inspector-tip {
  position: absolute;
  z-index: 3;
  width: max-content;
  max-width: 340px;
  padding: 7px 9px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--surface);
  box-shadow: 0 6px 20px rgb(15 23 42 / 22%);
  pointer-events: none;
  font-size: 10.5px;
  line-height: 1.45;
}

.tip-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
}

.tip-class {
  color: var(--ink);
  font-family: var(--mono);
  font-size: 11px;
  font-weight: 650;
}

.tip-depth {
  padding: 0 4px;
  border-radius: 4px;
  background: var(--surface-3);
  color: var(--muted);
  font-family: var(--mono);
  font-size: 9.5px;
}

.tip-grid {
  display: grid;
  grid-template-columns: 46px minmax(0, 1fr);
  gap: 1px 6px;
}

.tip-grid > span {
  color: var(--muted-2);
}

.tip-grid > b {
  max-width: 260px;
  overflow: hidden;
  color: var(--ink);
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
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
