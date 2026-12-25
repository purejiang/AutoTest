<script setup lang="ts">
import { computed } from 'vue'

import { LAYER_STATE_LABEL, TIMELINE_LAYERS, type RunTimeline } from './types'

const props = defineProps<{ data: RunTimeline }>()

const items = computed(() =>
  TIMELINE_LAYERS.map((item) => {
    const layer = props.data.layers[item.key as keyof RunTimeline['layers']]
    const state = layer?.state ?? 'not_enabled'
    return {
      key: item.key,
      name: item.label,
      state,
      stateLabel: LAYER_STATE_LABEL[state],
      reason: layer?.reason || '',
    }
  }),
)
</script>

<template>
  <div class="timeline-layer-status" aria-label="采集覆盖说明">
    <span
      v-for="item in items"
      :key="item.key"
      class="tl-layer-chip"
      :class="`state-${item.state}`"
      :title="item.reason ? `${item.name}：${item.stateLabel}（${item.reason}）` : `${item.name}：${item.stateLabel}`"
    >
      <span class="tl-layer-dot" />
      <span>{{ item.name }}</span>
      <span class="tl-layer-state">{{ item.state === 'available' ? '已采集' : item.state === 'empty' ? '范围内无记录' : item.stateLabel }}</span>
    </span>
  </div>
</template>
