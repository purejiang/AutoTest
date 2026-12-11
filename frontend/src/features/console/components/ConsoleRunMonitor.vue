<script setup lang="ts">
// 左列运行监控（mockup）：运行中接管设备列位置，显示脚本名 / 进度 / 分层步骤。
// 子脚本在进入时自动展开、逐节点执行、成功后自动折叠；失败保持展开，方便定位。
// 数据来自 ConsolePage 注入的 runner（唯一一份 WS 订阅），不在组件里重开事件流。
import { computed, nextTick, ref, watch } from 'vue'

import {
  groupLiveStepRows,
  type LiveStepGroup,
  type LiveStepRow,
} from '@/lib/runSteps'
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
  runId,
  runTitle,
  runStatus,
  runStatusMeta,
  currentStepLabel,
  stepRows,
  currentStepKey,
  progressPercent,
  progressTone,
  counts,
  terminal,
  terminalTitle,
  paused,
  starting,
  advancing,
  startError,
  elapsedText,
  isRowRunning,
  stepStatus,
  withDuration,
  canStart,
} = runner

const stepsRef = ref<HTMLElement | null>(null)
/** 用户手动展开/收起的组；自动规则仍负责未手动操作过的组。 */
const manualExpanded = ref<Record<string, boolean>>({})

const percent = computed(() => Math.max(0, Math.min(100, Math.round(progressPercent.value))))
const finished = computed(() => terminal.value && !starting.value && !advancing.value)
/** 已请求停止、引擎还在收尾：别继续显示「运行中」，否则像是不听使唤。 */
const stopping = computed(() => runStatus.value === 'stopping')
const counterText = computed(
  () =>
    `通过 ${counts.value.passed} · 失败 ${counts.value.failed}${
      counts.value.handled > 0 ? ` · 已处理 ${counts.value.handled}` : ''
    }`,
)
const stepLabel = computed(() => {
  if (advancing.value) return '准备下一个脚本…'
  if (finished.value) return terminalTitle.value
  if (paused.value) return '已暂停'
  if (stopping.value) return '正在停止…'
  return currentStepLabel.value
})

interface GroupStat {
  rows: LiveStepRow[]
  started: boolean
  finished: boolean
  failed: boolean
  hasCurrent: boolean
  count: number
}

const groups = computed<LiveStepGroup[]>(() => groupLiveStepRows(stepRows.value))

/** 每个 sub_script 容器及全部后代的聚合状态。 */
const groupStats = computed(() => {
  const map = new Map<string, GroupStat>()
  const terminalStatuses = new Set(['passed', 'failed', 'error', 'skipped', 'stopped'])
  const visit = (group: LiveStepGroup): GroupStat => {
    const childStats = group.children.map(visit)
    const descendants = childStats.flatMap((stat) => stat.rows)
    const rows = [group.row, ...descendants]
    const started =
      rows.some((row) => row.result !== null) ||
      rows.some((row) => row.matchKey === currentStepKey.value || isRowRunning(row))
    const containerDone =
      group.row.result !== null && terminalStatuses.has(group.row.result.status)
    const finished =
      containerDone || (childStats.length > 0 && childStats.every((stat) => stat.finished))
    const failed = rows.some(
      (row) => row.result?.status === 'failed' || row.result?.status === 'error',
    )
    const hasCurrent =
      rows.some((row) => row.matchKey === currentStepKey.value) || rows.some((row) => isRowRunning(row))
    const stat: GroupStat = { rows, started, finished, failed, hasCurrent, count: descendants.length }
    map.set(group.row.key, stat)
    return stat
  }
  groups.value.forEach(visit)
  return map
})

const ancestorsByKey = computed(() => {
  const map = new Map<string, string[]>()
  const walk = (group: LiveStepGroup): void => {
    map.set(group.row.key, group.ancestors)
    group.children.forEach(walk)
  }
  groups.value.forEach(walk)
  return map
})

/** 行号按完整 stepRows 计算，折叠后不重新编号。 */
const rowNumbers = computed(() => {
  const map = new Map<string, number>()
  stepRows.value.forEach((row, index) => map.set(row.key, index + 1))
  return map
})

function isExpanded(key: string): boolean {
  const manual = manualExpanded.value[key]
  if (manual !== undefined) return manual
  const stat = groupStats.value.get(key)
  if (!stat) return true
  if (stat.failed || stat.hasCurrent) return true
  // 已经开始但尚未结束（含暂停/停止中）时保持展开；未开始默认折叠。
  if (stat.started && !stat.finished) return true
  return false
}

const visibleRows = computed(() =>
  stepRows.value.filter((row) =>
    (ancestorsByKey.value.get(row.key) ?? []).every((key) => isExpanded(key)),
  ),
)

function isSubContainer(row: LiveStepRow): boolean {
  return row.type === 'sub_script' && (groupStats.value.get(row.key)?.count ?? 0) > 0
}

function childCount(row: LiveStepRow): number {
  return groupStats.value.get(row.key)?.count ?? 0
}

function toggleGroup(row: LiveStepRow): void {
  if (!isSubContainer(row)) return
  manualExpanded.value = {
    ...manualExpanded.value,
    [row.key]: !isExpanded(row.key),
  }
}

function rowClass(row: LiveStepRow): Record<string, boolean> {
  return {
    'is-current': isRowRunning(row),
    'is-paused': paused.value && row.matchKey === currentStepKey.value,
    'is-done': row.result?.status === 'passed',
    'is-failed': row.result?.status === 'failed' || row.result?.status === 'error',
    'is-pending': !row.result,
  }
}

// 新一轮运行重置手动展开状态；同一运行内保留用户选择。
watch(runId, () => {
  manualExpanded.value = {}
})

// 当前步自动展开（若之前被手动折叠），并滚动到可视区。
watch(currentStepKey, async () => {
  const row = stepRows.value.find((item) => item.matchKey === currentStepKey.value)
  if (row) {
    const ancestors = ancestorsByKey.value.get(row.key) ?? []
    if (ancestors.some((key) => manualExpanded.value[key] === false)) {
      const next = { ...manualExpanded.value }
      for (const key of ancestors) {
        if (next[key] === false) delete next[key]
      }
      manualExpanded.value = next
    }
  }
  await nextTick()
  stepsRef.value?.querySelector('.console-step.is-current')?.scrollIntoView?.({ block: 'nearest' })
})
</script>

<template>
  <div class="console-runmon">
    <div class="console-pane-head">
      <span class="title">运行监控</span>
      <StatusTag
        :tone="finished ? runStatusMeta.tone : paused || stopping ? 'amber' : 'blue'"
        dot
      >
        {{ finished ? runStatusMeta.label : paused ? '已暂停' : stopping ? '停止中' : '运行中' }}
      </StatusTag>
    </div>

    <div class="console-runmon-head">
      <div class="console-runmon-name" :title="runTitle">{{ runTitle }}</div>
      <div class="console-runmon-meta">
        <span>{{ stepLabel }}</span>
        <span>· {{ percent }}%</span>
        <span class="spacer" />
        <span v-if="deviceName || runner.deviceSerial">{{ deviceName || runner.deviceSerial }}</span>
      </div>
      <div class="console-runbar">
        <i :class="progressTone" :style="{ width: `${percent}%` }" />
      </div>
    </div>

    <div ref="stepsRef" class="console-runmon-steps">
      <div
        v-for="(row, index) in visibleRows"
        :key="row.key"
        :class="['console-step', rowClass(row)]"
        :style="{ paddingLeft: `${8 + row.depth * 12}px` }"
      >
        <span class="cs-index">{{ rowNumbers.get(row.key) ?? index + 1 }}</span>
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
        <button
          v-if="isSubContainer(row)"
          type="button"
          class="cs-chev"
          :aria-expanded="isExpanded(row.key)"
          :title="isExpanded(row.key) ? '收起子脚本节点' : '展开子脚本节点'"
          @click.stop="toggleGroup(row)"
        >
          <SignalIcon :name="isExpanded(row.key) ? 'chev-down' : 'chev-right'" :size="10" />
        </button>
        <span v-else class="cs-chev-placeholder" />
        <span class="cs-name" :title="row.name">{{ row.name }}</span>
        <span v-if="isSubContainer(row) && !isExpanded(row.key)" class="cs-count">
          {{ childCount(row) }}
        </span>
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
