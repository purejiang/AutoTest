<script setup lang="ts">
// 图片查看器：直接复用 Element Plus 的 ElImageViewer。
// 在当前页面用蒙版展示（不跳新页面），自带右上角关闭、放大/缩小、旋转、左右切换。
import { ElImageViewer } from 'element-plus'

const props = withDefaults(
  defineProps<{
    urls: string[]
    initialIndex?: number
  }>(),
  { initialIndex: 0 },
)

const emit = defineEmits<{ close: [] }>()
</script>

<template>
  <ElImageViewer
    v-if="props.urls.length > 0"
    :url-list="props.urls"
    :initial-index="props.initialIndex"
    teleported
    hide-on-click-modal
    @close="emit('close')"
  />
</template>
