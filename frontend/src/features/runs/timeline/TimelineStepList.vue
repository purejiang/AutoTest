<script setup lang="ts">
import { computed } from 'vue'

import { formatDuration, formatTime } from '@/lib/format'

import type { RunTimeline, TimelineNode, TimelineStep } from './types'

const props = defineProps<{ data: RunTimeline; activeStepId?: string | null }>()

const emit = defineEmits<{
  (e: 'select-step', step: TimelineStep): void
  (e: 'select-node', node: TimelineNode): void
}>()

function statusLabel(status: string): string {
  return (
    { passed: '通过', failed: '失败', error: '错误', skipped: '跳过' } as Record<string, string>
  )[status] ?? status
}

/** 耗时条以本次运行最长节点为满格，最短也保留 4% 以便看得见。 */
const maxDurationMs = computed(() => {
  const durations = props.data.steps.map((step) => Math.max(0, step.duration_ms || 0))
  return Math.max(1, ...durations)
})

function durationWidth(step: TimelineStep): string {
  const percent = Math.max(4, Math.min(100, Math.round(((step.duration_ms || 0) / maxDurationMs.value) * 100)))
  return `${percent}%`
}
</script>

<template>
  <div class="tl-step-list" role="list" aria-label="步骤与节点列表">
    <div
      v-for="step in data.steps"
      :key="step.step_result_id"
      role="listitem"
      class="tl-step-row"
      :class="{ active: activeStepId === step.step_id }"
    >
      <button
        type="button"
        class="tl-step-btn"
        :aria-pressed="activeStepId === step.step_id"
        @click="emit('select-step', step)"
      >
        <span class="tl-step-status" :class="`s-${step.status}`">{{ statusLabel(step.status) }}</span>
        <span class="tl-step-main">
          <span class="tl-step-name" :title="step.name">{{ step.name }}</span>
          <span class="tl-step-sub">
            <span class="tl-step-time code-text">
              {{ formatTime(step.started_at) }} – {{ formatTime(step.ended_at) }}
            </span>
            <span class="tl-step-dur">{{ formatDuration(step.duration_ms) }}</span>
          </span>
          <span class="tl-step-bar" aria-hidden="true">
            <i :class="`s-${step.status}`" :style="{ width: durationWidth(step) }" />
          </span>
        </span>
      </button>
      <div v-if="step.status === 'failed' || step.status === 'error'" class="tl-step-nodes">
        <button
          type="button"
          class="tl-node-btn fail"
          @click="emit('select-node', { ts: step.ended_at || step.started_at, step_id: step.step_id, name: step.name })"
        >
          失败节点
        </button>
      </div>
    </div>

    <div v-if="data.nodes.screenshots.length > 0" class="tl-node-group">
      <div class="tl-node-group-title">截图节点</div>
      <button
        v-for="(shot, index) in data.nodes.screenshots"
        :key="`${shot.artifact_id ?? index}`"
        type="button"
        class="tl-node-btn shot"
        @click="emit('select-node', shot)"
      >
        {{ formatTime(shot.ts) }} · {{ shot.name || `截图 #${index + 1}` }}{{ shot.approx ? '（近似时间）' : '' }}
      </button>
    </div>

    <div v-if="data.nodes.network_switches.length > 0" class="tl-node-group">
      <div class="tl-node-group-title">网络切换</div>
      <div v-for="(sw, index) in data.nodes.network_switches" :key="index" class="tl-node-text">
        {{ formatTime(sw.ts) }} · {{ sw.from }} → {{ sw.to }}
      </div>
    </div>
  </div>
</template>
