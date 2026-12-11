<script setup lang="ts">
// 定位方式切换：元素定位 / 坐标定位，用 AppTabs 的 segmented 胶囊样式。
// 受控组件：状态由父级持有（TargetEditor / 节点卡片头），这里只发 update:modelValue。
import { computed } from 'vue'

import AppTabs from '@/components/AppTabs.vue'
import type { AppTabItem } from '@/components/appTabs'
import type { LocatorMode } from '@/lib/target'

const props = withDefaults(defineProps<{ modelValue: LocatorMode; disabled?: boolean }>(), {
  disabled: false,
})

const emit = defineEmits<{ 'update:modelValue': [mode: LocatorMode] }>()

const items = computed<AppTabItem[]>(() => [
  { key: 'element', label: '元素定位', disabled: props.disabled },
  { key: 'point', label: '坐标定位', disabled: props.disabled },
])

// AppTabs 的 key 是 string，这里收窄回两档，避免把未知值传给父级。
function changeMode(key: string): void {
  if (key === 'element' || key === 'point') emit('update:modelValue', key)
}
</script>

<template>
  <AppTabs
    :model-value="modelValue"
    :items="items"
    variant="segmented"
    aria-label="定位方式"
    @update:model-value="changeMode"
  />
</template>
