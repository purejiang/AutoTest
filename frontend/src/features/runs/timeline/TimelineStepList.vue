<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'

import { formatDuration } from '@/lib/format'

import { formatTimeMs, stepErrorText } from './lib/format'
import { stepFullWindowMs, stepSegments, type StepSegmentKind } from './lib/stepSegments'
import type { RunTimeline, TimelineStep } from './types'

const props = defineProps<{ data: RunTimeline; activeStepId?: string | null }>()

const emit = defineEmits<{
  (e: 'select-step', step: TimelineStep): void
}>()

const rootRef = ref<HTMLElement | null>(null)

/** 行内分段条画完整窗口内的 前置/执行/后置 三段，与图上泳道和紫色带同区间。 */
function segmentsFor(step: TimelineStep): Array<{ kind: StepSegmentKind; percent: number }> {
  const segs = stepSegments(step)
  const total = segs.reduce((sum, seg) => sum + Math.max(0, seg.endMs - seg.startMs), 0)
  if (total <= 0) return [{ kind: 'exec', percent: 100 }]
  return segs
    .map((seg) => ({
      kind: seg.kind,
      percent: (Math.max(0, seg.endMs - seg.startMs) / total) * 100,
    }))
    .filter((seg) => seg.percent > 0)
    .map((seg) => ({ kind: seg.kind, percent: Math.max(3, seg.percent) }))
}

function segmentTitle(step: TimelineStep): string {
  const t = step.timing
  if (!t) return `完整窗口（执行）${formatDuration(step.duration_ms)}`
  return `前置等待 ${formatDuration(t.before_wait_ms)} + 执行 ${formatDuration(t.exec_ms)} + 后置停顿 ${formatDuration(t.after_wait_ms)}`
}

function windowRangeText(step: TimelineStep): string {
  const win = stepFullWindowMs(step)
  if (win) return `${formatTimeMs(new Date(win.startMs).toISOString())} ~ ${formatTimeMs(new Date(win.endMs).toISOString())}`
  return `${formatTimeMs(step.started_at)} ~ ${formatTimeMs(step.ended_at)}`
}

function statusText(status: string): string {
  return ({ passed: '通过', failed: '失败', error: '错误', skipped: '跳过' } as Record<string, string>)[status] ?? status
}

const screenshotCounts = computed(() => {
  const map = new Map<string, number>()
  for (const shot of props.data.nodes.screenshots) {
    if (!shot.step_id) continue
    map.set(shot.step_id, (map.get(shot.step_id) ?? 0) + 1)
  }
  return map
})

watch(
  () => props.activeStepId,
  async (id) => {
    if (!id || !rootRef.value) return
    await nextTick()
    const active = rootRef.value.querySelector('.tl-step-row.active')
    if (active && typeof active.scrollIntoView === 'function') {
      active.scrollIntoView({ block: 'nearest' })
    }
  },
)
</script>

<template>
  <div ref="rootRef" class="tl-step-list" role="list" aria-label="步骤与节点列表">
    <div
      v-for="(step, index) in data.steps"
      :key="step.step_result_id"
      role="listitem"
      class="tl-step-row"
      :class="[`s-${step.status}`, { active: activeStepId === step.step_id }]"
    >
      <button
        type="button"
        class="tl-step-btn"
        :aria-pressed="activeStepId === step.step_id"
        :aria-label="`${index + 1}. ${step.name}（${statusText(step.status)}，${formatDuration(step.duration_ms)}）`"
        @click="emit('select-step', step)"
      >
        <div class="tl-step-top">
          <span class="tl-step-name" :title="step.name">{{ step.name }}</span>
          <span v-if="step.status !== 'passed'" class="tl-step-status" :class="`s-${step.status}`">
            {{ statusText(step.status) }}
          </span>
          <span class="tl-step-dur" title="执行耗时（不含前置/后置等待）">{{ formatDuration(step.duration_ms) }}</span>
        </div>
        <div class="tl-step-meta">
          <span class="tl-step-time code-text">{{ windowRangeText(step) }}</span>
          <span class="tl-step-id code-text">{{ step.step_id }}</span>
          <span v-if="screenshotCounts.get(step.step_id)" class="tl-step-shot-count">
            截图 {{ screenshotCounts.get(step.step_id) }}
          </span>
        </div>
        <span class="tl-step-bar" :title="segmentTitle(step)" aria-hidden="true">
          <i
            v-for="(seg, si) in segmentsFor(step)"
            :key="si"
            :class="`seg-${seg.kind} s-${step.status}`"
            :style="{ flexGrow: seg.percent }"
          />
        </span>
        <div v-if="stepErrorText(step.error)" class="tl-step-error" :title="stepErrorText(step.error)">
          {{ stepErrorText(step.error) }}
        </div>
      </button>
    </div>
    <p v-if="data.steps.length === 0" class="hint tl-step-empty">当前曲线视野内没有步骤。</p>
  </div>
</template>
