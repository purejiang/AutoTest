<script setup lang="ts">
// 左列运行监控：运行/暂停/结束时接管设备列位置。
// 数据来自 ConsolePage 注入的 runner（唯一一份 WS 订阅），不在组件里重开事件流。
import { computed, nextTick, ref, watch } from 'vue'

import type { LiveStepRow } from '@/lib/runSteps'

import { useConsoleRunner } from '../lib/consoleContext'

const runner = useConsoleRunner()
const {
  runId,
  runTitle,
  runStatusMeta,
  currentStepLabel,
  currentStepName,
  stepRows,
  currentStepKey,
  progressPercent,
  progressTone,
  counts,
  terminalTitle,
  runStatus,
  terminal,
  active,
  paused,
  starting,
  startError,
  isRowRunning,
  stepStatus,
  withDuration,
  canStart,
} = runner

const stepsRef = ref<HTMLElement | null>(null)

const percent = computed(() => Math.max(0, Math.min(100, Math.round(progressPercent.value))))
const finished = computed(() => terminal.value && !starting.value)
const counterText = computed(
  () => `通过 ${counts.value.passed} · 失败 ${counts.value.failed}${counts.value.handled > 0 ? ` · 已处理 ${counts.value.handled}` : ''}`,
)

function rowClass(row: LiveStepRow): Record<string, boolean> {
  return {
    'is-current': isRowRunning(row),
    'is-paused': paused.value && row.matchKey === currentStepKey.value,
    'is-done': row.result?.status === 'passed',
    'is-failed': row.result?.status === 'failed' || row.result?.status === 'error',
    'is-pending': !row.result,
  }
}

// 当前步自动滚动到可视区（用户手动滚动时也只在切步时滚一次）。
watch(currentStepKey, async () => {
  await nextTick()
  stepsRef.value?.querySelector('.console-step.is-current')?.scrollIntoView?.({ block: 'nearest' })
})
</script>

<template>
  <div class="console-runmon">
    <div class="console-runmon-head">
      <div class="console-runmon-name" :title="runTitle">{{ runTitle }}</div>
      <div class="console-runmon-meta">
        <span>#{{ runId ?? '—' }} · {{ runStatusMeta.label }}</span>
        <span>{{ finished ? '已完成' : paused ? '已暂停' : currentStepLabel }}</span>
      </div>
      <div class="console-runmon-meta" style="margin-top: 2px">
        <span class="console-xs">{{ currentStepName || '等待下一步' }}</span>
      </div>
      <div class="console-runbar">
        <i :class="progressTone" :style="{ width: `${percent}%` }" />
      </div>
    </div>

    <div ref="stepsRef" class="console-runmon-steps">
      <div
        v-for="(row, index) in stepRows"
        :key="row.key"
        :class="['console-step', rowClass(row)]"
        :style="{ paddingLeft: `${12 + row.depth * 12}px` }"
      >
        <span class="cs-index">{{ index + 1 }}</span>
        <span class="cs-state">
          <span v-if="isRowRunning(row)" class="console-step-spinner" />
          <span v-else :class="['dot', stepStatus(row).tone === 'green' ? 'online' : stepStatus(row).tone === 'red' ? 'err' : stepStatus(row).tone === 'amber' ? 'paused' : 'idle']" />
        </span>
        <span class="cs-name" :title="row.name">{{ row.name }}</span>
        <span class="cs-dur">{{ withDuration(stepStatus(row).label, row) }}</span>
      </div>

      <p v-if="stepRows.length === 0 && !starting" class="console-dev-empty">暂无步骤数据</p>
      <p v-if="starting" class="console-dev-empty">正在创建设备运行…</p>
    </div>

    <div class="console-runmon-foot">
      <div class="console-runmon-result">
        <template v-if="finished">{{ terminalTitle }}</template>
        <template v-else>{{ runStatus === 'paused' ? '已暂停，可在镜像上手动干预' : '运行中…' }}</template>
        <div class="console-xs">{{ counterText }}</div>
      </div>
      <div v-if="startError" class="inline-error">{{ startError }}</div>
      <div class="console-runmon-actions">
        <el-button size="small" :disabled="active || starting" @click="runner.closeMonitor()">关闭</el-button>
        <el-button
          size="small"
          type="primary"
          :disabled="!canStart || !finished"
          @click="runner.rerun()"
        >
          重新运行
        </el-button>
      </div>
    </div>
  </div>
</template>