<script setup lang="ts">
// 节点悬停信息卡（唯一实现）：绝对定位在参考容器内，跟随指针并贴边翻转 / 夹取，不接收指针事件。
// 位置算法是 devices/lib/hierarchy.ts 的纯函数 tooltipPosition；组件只负责测量自身尺寸并把结果变成 style。
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { tooltipPosition, type TipRow } from './lib/hierarchy'

const props = withDefaults(
  defineProps<{
    rows: TipRow[]
    /** 信息卡标题（通常是节点短类名）。 */
    title?: string
    /** 层级深度，显示为 L{n}。 */
    depth?: number | null
    /** 指针屏幕坐标（clientX / clientY）；为空时不显示。 */
    pointer?: { clientX: number; clientY: number } | null
    /** 定位参考容器；不传时用父元素。 */
    container?: HTMLElement | null
    maxWidth?: number
  }>(),
  {
    title: '',
    depth: null,
    pointer: null,
    container: null,
    maxWidth: 340,
  },
)

const tipRef = ref<HTMLDivElement | null>(null)
/** 渲染后测量的自身尺寸（px）；首次渲染前为 0，定位函数会先贴边夹取再在测量后修正。 */
const size = ref<{ width: number; height: number }>({ width: 0, height: 0 })
let resizeObserver: ResizeObserver | null = null

function measure(): void {
  const el = tipRef.value
  if (!el) return
  const width = el.offsetWidth || 0
  const height = el.offsetHeight || 0
  if (width === size.value.width && height === size.value.height) return
  size.value = { width, height }
}

function positionStyle(): Record<string, string> {
  const pointer = props.pointer
  if (!pointer) return {}
  const container = props.container ?? tipRef.value?.parentElement ?? null
  if (!container) return {}
  const rect = container.getBoundingClientRect()
  const position = tooltipPosition(pointer, rect, size.value)
  return { left: `${position.left}px`, top: `${position.top}px` }
}

const position = computed(() => positionStyle())

watch(
  () => [props.pointer, props.rows, props.maxWidth, props.container],
  () => {
    void nextTick(measure)
  },
)

onMounted(() => {
  measure()
  if (typeof ResizeObserver !== 'undefined' && tipRef.value) {
    resizeObserver = new ResizeObserver(() => measure())
    resizeObserver.observe(tipRef.value)
  }
})

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  resizeObserver = null
})
</script>

<template>
  <div
    ref="tipRef"
    class="hierarchy-tip"
    :style="[position, { maxWidth: `${props.maxWidth}px` }]"
    role="tooltip"
  >
    <div v-if="props.title || props.depth !== null" class="tip-head">
      <span v-if="props.title" class="tip-class">{{ props.title }}</span>
      <span v-if="props.depth !== null" class="tip-depth">L{{ props.depth }}</span>
    </div>
    <div class="tip-grid">
      <template v-for="(row, index) in props.rows" :key="index">
        <span>{{ row.label }}</span><b>{{ row.value }}</b>
      </template>
    </div>
  </div>
</template>

<style scoped>
.hierarchy-tip {
  position: absolute;
  z-index: 4;
  width: max-content;
  padding: 7px 9px;
  border: 1px solid var(--line);
  border-radius: var(--r-sm);
  background: var(--surface);
  box-shadow: 0 6px 20px var(--scrim);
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
  border-radius: var(--r-xs);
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
</style>
