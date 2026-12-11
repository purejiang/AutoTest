<script setup lang="ts">
// 坐标定位编辑：屏幕坐标 X / Y（像素，最小 0）。
// 布局沿用 scripts.css 的 .target-row / .target-coord，由脚本页引入；元素定位见 ElementLocator.vue。
import { numberOrNull } from '@/lib/format'
import type { Target } from '@/types/api'

const props = withDefaults(defineProps<{ value: Target; disabled?: boolean }>(), { disabled: false })
const emit = defineEmits<{ 'update:value': [target: Target] }>()

// 与 TargetEditor.changeX / changeY 一致：改一侧时保留另一侧坐标，清空则写 undefined（JSON 里省略）。
function changeX(value: number | undefined): void {
  emit('update:value', {
    ...props.value,
    by: 'point',
    x: numberOrNull(value) ?? undefined,
    y: props.value.y,
  })
}

function changeY(value: number | undefined): void {
  emit('update:value', {
    ...props.value,
    by: 'point',
    x: props.value.x,
    y: numberOrNull(value) ?? undefined,
  })
}
</script>

<template>
  <div class="target-row">
    <el-input-number
      :model-value="value.x"
      class="target-coord"
      size="small"
      :min="0"
      :disabled="disabled"
      controls-position="right"
      @update:model-value="changeX"
    >
      <template #prefix>X</template>
    </el-input-number>
    <el-input-number
      :model-value="value.y"
      class="target-coord"
      size="small"
      :min="0"
      :disabled="disabled"
      controls-position="right"
      @update:model-value="changeY"
    >
      <template #prefix>Y</template>
    </el-input-number>
  </div>
</template>
