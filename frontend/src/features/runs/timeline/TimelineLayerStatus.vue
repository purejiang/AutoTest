<script setup lang="ts">
import { computed } from 'vue'

import type { RunTimeline } from './types'
import { buildLayerStatusItems } from './lib/layerStatus'

const props = defineProps<{ data: RunTimeline }>()

const items = computed(() => buildLayerStatusItems(props.data))
const availableCount = computed(() => items.value.filter((item) => item.state === 'available').length)
</script>

<template>
  <div class="tl-layer-bar" aria-label="采集覆盖说明">
    <span class="tl-layer-summary">已采集 {{ availableCount }}/{{ items.length }}</span>
    <ul class="tl-layer-list">
      <li
        v-for="item in items"
        :key="item.key"
        class="tl-layer-item"
        :class="`tone-${item.tone}`"
        :title="item.tooltip"
      >
        <span class="tl-layer-dot" aria-hidden="true" />
        <span class="tl-layer-name">{{ item.name }}</span>
        <span v-if="item.stateText" class="tl-layer-state">{{ item.stateText }}</span>
      </li>
    </ul>
  </div>
</template>
