<script setup lang="ts">
// 左列运行监控（mockup）：运行中接管设备列位置，显示脚本名 / 进度 / 步骤（自动滚动 + 当前步高亮）。
// 数据来自 ConsolePage 注入的 runner（唯一一份 WS 订阅），不在组件里重开事件流。
import { computed, nextTick, ref, watch } from 'vue'

import type { LiveStepRow } from '@/lib/runSteps'
import StatusTag from '@/components/StatusTag.vue'
import SignalIcon from '@/components/SignalIcon.vue'

import { useConsoleRunner } from '../lib/consoleContext'

const props = withDefaults(
  defineProps<{
    /** 当前设备显示名（mockup：脚本名下方右侧显示设备）。 */
    deviceName?: string | null
  }>(),
  { deviceName: null },
)

const runner = useConsoleRunner()
const {
  runTitle,
  runStatus,
  runStatusMeta,
  currentStepLabel,
  stepRows,
  currentStepKey,
  progressPercent,
  progressTone,
  counts,
  terminalTitle,
  terminal,
  paused,
  starting,
  startError,
  elapsedText,
  isRowRunning,
  stepStatus,
  withDuration,
  canStart,
} = runner

const stepsRef = ref<HTMLElement | null>(null)

const percent = computed(() => Math.max(0, Math.min(100, Math.round(progressPercent.value))))
const finished = computed(() => terminal.value && !starting.value)
/** 已请求停止、引擎还在收尾：别继续显示「运行中」，否则像是不听使唤。 */
const stopping = computed(() => runStatus.value === 'stopping')
const counterText = computed(
  () =>
    `通过 ${counts.value.passed} · 失败 ${counts.value.failed}${
      counts.value.handled > 0 ? ` · 已处理 ${counts.value.handled}` : ''
    }`,
)
const stepLabel = computed(() => {
  if (finished.value) return terminalTitle.value
  if (paused.value) return '已暂停'
  if (stopping.value) return '正在停止…'
  return currentStepLabel.value
})

function rowClass(row: LiveStepRow): Record<string, boolean> {
  return {
    'is-current': isRowRunning(row),
    'is-paused': paused.value && row.matchKey === currentStepKey.value,
    'is-done': row.result?.status === 'passed',
    'is-failed': row.result?.status === 'failed' || row.result?.status === 'error',
    'is-pending': !row.result,
  }
}

// 当前步自动滚动到可视区（只在切步时滚一次，用户手动滚动不受定时器打扰）。
watch(currentStepKey, async () => {
  await nextTick()
  stepsRef.value?.querySelector('.console-step.is-current')?.scrollIntoView?.({ block: 'nearest' })
})
</script>

<template>
  <div class="console-runmon">
    <div class="console-pane-head">
      <span class="title">运行监控</span>
      <StatusTag
        :tone="finished ? runStatusMeta.tone : paused || stopping ? 'amber' : 'green'"
        dot
      >
        {{ finished ? runStatusMeta.label : paused ? '已暂停' : stopping ? '停止中' : '运行中' }}
      </StatusTag>
    </div>

    <div class="console-runmon-head">
      <div class="console-runmon-name" :title="runTitle">{{ runTitle }}</div>
      <div class="console-runmon-meta">
        <span>{{ stepLabel }}</span>
        <span class="spacer" />
        <span v-if="deviceName || runner.deviceSerial">{{ deviceName || runner.deviceSerial }}</span>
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
        :style="{ paddingLeft: `${8 + row.depth * 12}px` }"
      >
        <span class="cs-index">{{ index + 1 }}</span>
        <span class="cs-state">
          <span v-if="isRowRunning(row)" class="console-step-spinner" />
          <SignalIcon
            v-else-if="stepStatus(row).tone === 'green'"
            name="check"
            :size="11"
            class="cs-state-ic ok"
          />
          <SignalIcon
            v-else-if="stepStatus(row).tone === 'red'"
            name="x"
            :size="11"
            class="cs-state-ic err"
          />
          <SignalIcon
            v-else-if="paused && row.matchKey === currentStepKey"
            name="pause"
            :size="10"
            class="cs-state-ic warn"
          />
          <span v-else class="dot-pending" />
        </span>
        <span class="cs-name" :title="row.name">{{ row.name }}</span>
        <span class="cs-dur">{{ withDuration(stepStatus(row).label, row) }}</span>
      </div>

      <p v-if="stepRows.length === 0 && !starting" class="console-dev-empty">暂无步骤数据</p>
      <p v-if="starting" class="console-dev-empty">正在创建设备运行…</p>
    </div>

    <p v-if="startError" class="inline-error console-runmon-error">{{ startError }}</p>

    <div v-if="finished" class="console-runmon-foot">
      <div class="console-runmon-result">
        <strong>{{ terminalTitle }}</strong> · {{ elapsedText }} · {{ currentStepLabel }}
        <div class="console-xs">{{ counterText }}</div>
      </div>
      <div class="console-runmon-actions">
        <el-button
          size="small"
          type="primary"
          :disabled="!canStart"
          @click="runner.rerun()"
        >
          重新运行
        </el-button>
        <el-button size="small" @click="runner.closeMonitor()">关闭</el-button>
      </div>
    </div>
  </div>
</template>