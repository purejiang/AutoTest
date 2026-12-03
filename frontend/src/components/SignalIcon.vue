<script setup lang="ts">
// Signal 线性图标：<use> 引用 App.vue 里挂一次的精灵，避免每个图标内联一遍路径。
// size 用内联样式（覆盖 CSS），不传则完全交给使用处的 class 控制。
import type { SignalIconName } from './icons'

withDefaults(
  defineProps<{
    name: SignalIconName
    size?: number
    /** 有意义的图标（非装饰）传 label，会变成 role="img"；否则对读屏隐藏。 */
    label?: string
  }>(),
  { size: undefined, label: undefined },
)
</script>

<template>
  <svg
    class="signal-ic"
    :style="size ? { width: `${size}px`, height: `${size}px` } : undefined"
    :role="label ? 'img' : undefined"
    :aria-label="label"
    :aria-hidden="label ? undefined : 'true'"
    focusable="false"
  >
    <use :href="`#i-${name}`" />
  </svg>
</template>
