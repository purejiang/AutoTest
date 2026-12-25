<script setup lang="ts">
// 左列运行监控：单脚本时平铺节点；队列时按脚本分组——当前脚本自动展开节点、
// 完成后折叠并展开下一个，顶部总进度条 + 每个脚本项右侧显示脚本内进度。
// 子脚本在进入时自动展开、逐节点执行、成功后自动折叠；失败保持展开，方便定位。
// 数据来自 ConsolePage 注入的 runner（唯一一份 WS 订阅），不在组件里重开事件流。
import { computed, nextTick, ref, watch } from 'vue'

import { formatDuration } from '@/lib/format'
import {
  groupLiveStepRows,
  type LiveStepGroup,
  type LiveStepRow,
} from '@/lib/runSteps'
import StatusTag from '@/components/StatusTag.vue'
import SignalIcon from '@/components/SignalIcon.vue'

import { useConsoleRunner } from '../lib/consoleContext'
import { queueItemStatusMeta, type QueueItem } from '../lib/queue'
import { queueMonitorProgress, type QueueItemProgress } from '../lib/queueMonitor'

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
  doneSteps,
  totalSteps,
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
  canStart,
  queue,
} = runner

const stepsRef = ref<HTMLElement | null>(null)
/** 用户手动展开/收起的组；自动规则仍负责未手动操作过的组。 */
const manualExpanded = ref<Record<string, boolean>>({})

const percent = computed(() => Math.max(0, Math.min(100, Math.round(progressPercent.value))))
const isQueue = computed(() => runner.queueMode)
const queueItems = computed(() => queue.items)
/** 启动/衔接窗口里实时数据仍属于上一个脚本，不能当成本脚本的进度。 */
const liveProgressReady = computed(() => !starting.value && !advancing.value)
const queueProgress = computed(() =>
  queueMonitorProgress(queueItems.value, queue.currentUid, {
    done: liveProgressReady.value ? doneSteps.value : 0,
    total: liveProgressReady.value ? totalSteps.value : 0,
    percent: liveProgressReady.value ? percent.value : 0,
  }),
)
const queueCompletedCount = computed(
  () =>
    queueItems.value.filter(
      (item) => item.status !== 'pending' && item.status !== 'running',
    ).length,
)
/** 顶部总进度：队列模式按全部脚本的真实节点数加权，单脚本就是当前运行进度。 */
const topPercent = computed(() => (isQueue.value ? queueProgress.value.overallPercent : percent.value))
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

/** 左侧状态图标已表达通过/失败，右侧只保留耗时，避免重复「通过」。 */
function rowDuration(row: LiveStepRow): string {
  const duration = row.result?.duration_ms
  return duration ? formatDuration(duration) : ''
}

// ---- 队列模式：每个脚本项的进度展示 ----
function queueItemProgress(uid: string): QueueItemProgress {
  return queueProgress.value.byUid[uid] ?? { done: 0, total: 0, percent: 0 }
}

function queueProgressText(uid: string): string {
  const progress = queueItemProgress(uid)
  if (progress.total <= 0) return progress.percent > 0 ? `${progress.percent}%` : '—'
  return `${progress.done}/${progress.total}`
}

function queueItemClass(item: QueueItem): Record<string, boolean> {
  return {
    'is-current': item.uid === queue.currentUid && item.status === 'running',
    'is-done': item.status === 'passed' || item.status === 'partial',
    'is-failed': item.status === 'failed' || item.status === 'stopped',
    'is-skipped': item.status === 'skipped',
  }
}

function queueProgressTone(item: QueueItem): string {
  if (item.status === 'passed' || item.status === 'partial') return 'done'
  if (item.status === 'failed' || item.status === 'stopped') return 'failed'
  return ''
}

interface QueueSnapshotRow {
  row: LiveStepRow
  number: number
}

/** 每个队列项结束前的节点快照：脚本折叠后仍可手动展开回看。 */
const itemStepSnapshots = ref<Record<string, QueueSnapshotRow[]>>({})
/** 用户手动展开/收起队列脚本项；未手动操作过的项按自动规则（当前脚本展开）。 */
const manualQueueExpanded = ref<Record<string, boolean>>({})

function queueItemRows(item: QueueItem): QueueSnapshotRow[] {
  if (item.uid === queue.currentUid && item.status === 'running' && liveProgressReady.value) {
    return visibleRows.value.map((row, index) => ({
      row,
      number: rowNumbers.value.get(row.key) ?? index + 1,
    }))
  }
  return itemStepSnapshots.value[item.uid] ?? []
}

function queueItemHasRows(item: QueueItem): boolean {
  return queueItemRows(item).length > 0
}

function queueItemLive(item: QueueItem): boolean {
  return item.uid === queue.currentUid && item.status === 'running' && liveProgressReady.value
}

function queueItemPlaceholder(item: QueueItem): string {
  if (item.uid === queue.currentUid && item.status === 'running') return '正在创建设备运行…'
  if (item.status === 'pending') return '等待执行'
  if (item.status === 'skipped') return '已取消'
  return '未保留节点明细'
}

/** 默认只有正在执行的脚本展开；完成后折叠；手动点过则按用户选择。 */
function queueItemExpanded(item: QueueItem): boolean {
  const manual = manualQueueExpanded.value[item.uid]
  if (manual !== undefined) return manual
  return item.uid === queue.currentUid && item.status === 'running'
}

function toggleQueueItem(item: QueueItem): void {
  if (!queueItemHasRows(item)) return
  manualQueueExpanded.value = {
    ...manualQueueExpanded.value,
    [item.uid]: !queueItemExpanded(item),
  }
}

function snapshotRowClass(row: LiveStepRow): Record<string, boolean> {
  return {
    'is-done': row.result?.status === 'passed',
    'is-failed': row.result?.status === 'failed' || row.result?.status === 'error',
    'is-pending': !row.result,
  }
}

// 新一轮运行重置手动展开状态；同一运行内保留用户选择。
watch(runId, () => {
  manualExpanded.value = {}
})

// 新的队列运行开始时清掉上一轮的手动展开与节点快照。
watch(
  () => queue.status,
  (next, previous) => {
    if (next === 'running' && previous !== 'running' && previous !== 'paused') {
      manualQueueExpanded.value = {}
      itemStepSnapshots.value = {}
    }
  },
)

// 持续记录当前脚本的节点快照；脚本结束/切到下一个后仍可展开回看。
watch(
  () => [
    queue.currentUid,
    stepRows.value,
    visibleRows.value,
    starting.value,
    queue.items.map((item) => `${item.uid}:${item.status}`).join('|'),
  ] as const,
  () => {
    if (!isQueue.value || starting.value) return
    const uid = queue.currentUid
    if (!uid) return
    const item = queue.items.find((entry) => entry.uid === uid)
    if (!item || item.status === 'pending' || item.status === 'skipped') return
    if (visibleRows.value.length === 0) return
    const rows = visibleRows.value.map((row, index) => ({
      row,
      number: rowNumbers.value.get(row.key) ?? index + 1,
    }))
    itemStepSnapshots.value = { ...itemStepSnapshots.value, [uid]: rows }
  },
  { immediate: true },
)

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

// 队列切到下一个脚本时，确保新的当前脚本项进入可视区。
watch(
  () => queue.currentUid,
  async () => {
    await nextTick()
    stepsRef.value?.querySelector('.cq-item.is-current')?.scrollIntoView?.({ block: 'nearest' })
  },
)
</script>

<template>
  <div class="console-runmon">
    <div class="console-pane-head">
      <span class="title">{{ isQueue ? '运行队列' : '运行监控' }}</span>
      <StatusTag
        :tone="finished ? runStatusMeta.tone : paused || stopping ? 'amber' : 'blue'"
        dot
      >
        {{ finished ? runStatusMeta.label : paused ? '已暂停' : stopping ? '停止中' : '运行中' }}
      </StatusTag>
    </div>

    <div class="console-runmon-head" :class="{ 'is-queue': isQueue }">
      <template v-if="isQueue">
        <div class="console-runmon-meta console-runmon-total">
          <span>总进度</span>
          <span>{{ queueProgress.overallDone }} / {{ queueProgress.overallTotal }} 节点</span>
          <span>· {{ topPercent }}%</span>
        </div>
      </template>
      <template v-else>
        <div class="console-runmon-name" :title="runTitle">{{ runTitle }}</div>
        <div class="console-runmon-meta">
          <span>{{ stepLabel }}</span>
          <span>· {{ topPercent }}%</span>
        </div>
      </template>
      <div class="console-runbar">
        <i :class="progressTone" :style="{ width: `${topPercent}%` }" />
      </div>
    </div>

    <!-- 队列模式：按脚本分组，当前脚本展开节点 -->
    <div v-if="isQueue" ref="stepsRef" class="console-runmon-steps console-queue-monitor">
      <div
        v-for="(item, index) in queueItems"
        :key="item.uid"
        :class="['cq-item', queueItemClass(item)]"
      >
        <button
          type="button"
          :class="['cq-head', { 'can-toggle': queueItemHasRows(item) }]"
          :disabled="!queueItemHasRows(item)"
          :aria-expanded="queueItemHasRows(item) ? queueItemExpanded(item) : undefined"
          :title="queueItemHasRows(item) ? (queueItemExpanded(item) ? '收起节点' : '展开节点') : undefined"
          @click="toggleQueueItem(item)"
        >
          <span v-if="queueItemHasRows(item)" class="cq-chev">
            <SignalIcon :name="queueItemExpanded(item) ? 'chev-down' : 'chev-right'" :size="10" />
          </span>
          <span v-else class="cq-chev-placeholder" />
          <span class="cq-state" :title="queueItemStatusMeta(item.status).label">
            <SignalIcon
              v-if="paused && item.uid === queue.currentUid && item.status === 'running'"
              name="pause"
              :size="10"
              class="cs-state-ic warn"
            />
            <span
              v-else-if="item.uid === queue.currentUid && item.status === 'running'"
              class="console-step-spinner"
            />
            <SignalIcon
              v-else-if="item.status === 'passed' || item.status === 'partial'"
              name="check"
              :size="11"
              class="cs-state-ic ok"
            />
            <SignalIcon
              v-else-if="item.status === 'failed' || item.status === 'stopped'"
              name="x"
              :size="11"
              class="cs-state-ic err"
            />
            <span v-else class="dot-pending" />
          </span>
          <span class="cq-index">{{ index + 1 }}</span>
          <span class="cq-name" :title="item.scriptName">{{ item.scriptName }}</span>
          <span class="cq-progress">
            <span class="cq-progress-text">{{ queueProgressText(item.uid) }}</span>
            <span class="cq-progress-bar" aria-hidden="true">
              <i
                :class="queueProgressTone(item)"
                :style="{ width: `${queueItemProgress(item.uid).percent}%` }"
              />
            </span>
          </span>
        </button>

        <div v-if="queueItemExpanded(item)" class="cq-steps">
          <template v-if="queueItemLive(item)">
            <div
              v-for="(row, rowIndex) in visibleRows"
              :key="row.key"
              :class="['console-step', rowClass(row)]"
              :style="{ paddingLeft: `${8 + row.depth * 12}px` }"
            >
              <span class="cs-index">{{ rowNumbers.get(row.key) ?? rowIndex + 1 }}</span>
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
              <span class="cs-dur">{{ rowDuration(row) }}</span>
            </div>

            <p v-if="stepRows.length === 0 && !starting" class="console-dev-empty">暂无步骤数据</p>
            <p v-if="starting" class="console-dev-empty">正在创建设备运行…</p>
          </template>
          <template v-else>
            <div
              v-for="entry in queueItemRows(item)"
              :key="entry.row.key"
              :class="['console-step', snapshotRowClass(entry.row)]"
              :style="{ paddingLeft: `${8 + entry.row.depth * 12}px` }"
            >
              <span class="cs-index">{{ entry.number }}</span>
              <span class="cs-state">
                <SignalIcon
                  v-if="entry.row.result?.status === 'passed'"
                  name="check"
                  :size="11"
                  class="cs-state-ic ok"
                />
                <SignalIcon
                  v-else-if="
                    entry.row.result?.status === 'failed' || entry.row.result?.status === 'error'
                  "
                  name="x"
                  :size="11"
                  class="cs-state-ic err"
                />
                <span v-else class="dot-pending" />
              </span>
              <span class="cs-chev-placeholder" />
              <span class="cs-name" :title="entry.row.name">{{ entry.row.name }}</span>
              <span class="cs-dur">{{ rowDuration(entry.row) }}</span>
            </div>
            <p v-if="queueItemRows(item).length === 0" class="console-dev-empty">
              {{ queueItemPlaceholder(item) }}
            </p>
          </template>
        </div>
      </div>

      <p v-if="queueItems.length === 0" class="console-dev-empty">队列为空</p>
      <p v-if="starting && queueItems.length === 0" class="console-dev-empty">
        正在创建设备运行…
      </p>
    </div>

    <!-- 单脚本：平铺节点列表 -->
    <div v-else ref="stepsRef" class="console-runmon-steps">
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
        <span class="cs-dur">{{ rowDuration(row) }}</span>
      </div>

      <p v-if="stepRows.length === 0 && !starting" class="console-dev-empty">暂无步骤数据</p>
      <p v-if="starting" class="console-dev-empty">正在创建设备运行…</p>
    </div>

    <p v-if="startError" class="inline-error console-runmon-error">{{ startError }}</p>

    <div v-if="finished" class="console-runmon-foot">
      <div v-if="isQueue" class="console-runmon-result">
        <strong>{{ terminalTitle }}</strong> · 全部 {{ queueProgress.overallDone }} / {{ queueProgress.overallTotal }} 节点
        <div class="console-xs">已完成 {{ queueCompletedCount }} / {{ queueItems.length }} 个脚本</div>
      </div>
      <div v-else class="console-runmon-result">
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
