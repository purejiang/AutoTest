<script setup lang="ts">
// 实时耗时展示：只负责渲染整秒时钟，计时逻辑统一在 useElapsedClock。
import { toRef } from 'vue'

import { useElapsedClock, type TimeInput } from '@/composables/useElapsedClock'

const props = defineProps<{
  startedAt?: TimeInput
  running?: boolean
  accumulatedMs?: number
  fixedMs?: number | null
}>()

const clock = useElapsedClock({
  startedAt: toRef(props, 'startedAt'),
  running: toRef(props, 'running'),
  accumulatedMs: toRef(props, 'accumulatedMs'),
  fixedMs: toRef(props, 'fixedMs'),
})
</script>

<template>
  <span class="elapsed-clock mono">{{ clock.text.value }}</span>
</template>

<style scoped>
.elapsed-clock {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
</style>
