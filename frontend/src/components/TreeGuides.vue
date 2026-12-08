<script setup lang="ts">
// 扁平树行的缩进引导线：每个祖先层级一条竖线，当前层可选一条横肘线。
// 行本身负责为内容留出 depth*indent 的左侧空间；这里只画线，不参与点击。
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    depth: number
    indent?: number
    /** 向上下延伸，跨过表格行内边距，让竖线连续。 */
    extend?: number
    /** 是否绘制当前层的横肘线；层级树可关掉，只保留竖线。 */
    elbow?: boolean
    /** 第一条竖线的 x 坐标；默认 indent/2，对齐旧版缩进。 */
    startOffset?: number
  }>(),
  { indent: 16, extend: 0, elbow: true, startOffset: undefined },
)

const levels = computed(() => Array.from({ length: Math.max(0, props.depth) }, (_, i) => i + 1))

function guideX(level: number): string {
  const start = props.startOffset ?? props.indent / 2
  return `${(level - 1) * props.indent + start}px`
}
</script>

<template>
  <span
    v-if="props.depth > 0"
    class="tree-guides"
    :style="{ top: `-${props.extend}px`, bottom: `-${props.extend}px` }"
    aria-hidden="true"
  >
    <i v-for="level in levels" :key="level" class="tree-v" :style="{ left: guideX(level) }" />
    <i
      v-if="props.elbow"
      class="tree-elbow"
      :style="{ left: guideX(props.depth), width: `${props.indent / 2}px` }"
    />
  </span>
</template>

<style scoped>
.tree-guides {
  position: absolute;
  inset: 0;
  z-index: 0;
  pointer-events: none;
}

.tree-v {
  position: absolute;
  top: 0;
  bottom: 0;
  border-left: 1px solid var(--line);
}

.tree-elbow {
  position: absolute;
  top: 50%;
  border-top: 1px solid var(--line);
}
</style>
