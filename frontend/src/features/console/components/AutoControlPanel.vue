<script setup lang="ts">
// 控制台右栏「自动控制」（v0.3 mockup）：运行队列 + 运行变量 + 最近运行 + 环境行 + AI 占位。
// 队列执行全部走 ConsolePage 注入的 runner，不在组件里重复创建运行/WS。
import { computed, ref, watch } from 'vue'

import { get } from '@/api/client'
import { useRuns } from '@/api/runs'
import { useScript, useScripts } from '@/api/scripts'
import type { Script } from '@/types/api'
import { formatRelative, runStatusMeta } from '@/lib/format'
import StatusTag from '@/components/StatusTag.vue'
import SignalIcon from '@/components/SignalIcon.vue'

import RootVariablesPanel from '../RootVariablesPanel.vue'
import AddScriptsDialog from './AddScriptsDialog.vue'
import QueueItemParamsDialog from './QueueItemParamsDialog.vue'
import QueueParamsDialog from './QueueParamsDialog.vue'
import { useConsoleRunner } from '../lib/consoleContext'
import type { QueueItem } from '../lib/queue'
import {
  displayVariableValue,
  mergeQueueParamDraft,
  queueParamGaps,
  scriptVariableDefaults,
  type QueueParamGap,
} from '../lib/runParams'

const props = defineProps<{
  serial: string | null
  /** 当前设备是否在线（仅供队列提示） */
}>()

const emit = defineEmits<{
  openRun: [runId: number]
  openAllRuns: []
  openScripts: []
}>()

const runner = useConsoleRunner()
const {
  queue,
  startQueue,
  starting,
  canStart,
  startError,
  paused,
  runStatus,
  currentStepLabel,
} = runner

const addOpen = ref(false)
const varsOpen = ref(false)
const paramsOpen = ref(false)

// ---- 必填参数预检（只校验 required_variables，不改 stores/runQueue.ts） ----
const queueParamsOpen = ref(false)
const paramGaps = ref<QueueParamGap[]>([])
const resolvingParams = ref(false)
const missingParamCount = computed(() => paramGaps.value.length)

// 列表接口带 data，可一次建 map；超过 500 条或恢复队列里的老脚本再用单条 GET 兜底。
const scriptsQuery = useScripts({ limit: 500, offset: 0 })

async function loadScriptMap(): Promise<Map<string, Script | null>> {
  if (!scriptsQuery.data.value && typeof scriptsQuery.refetch === 'function') {
    try {
      await scriptsQuery.refetch()
    } catch {
      // 列表失败时退回逐条拉取（下面会处理）
    }
  }
  const map = new Map<string, Script | null>()
  for (const item of scriptsQuery.data.value?.items ?? []) map.set(item.id, item)
  const unknownIds = [...new Set(queue.items.map((item) => item.scriptId))].filter(
    (id) => !map.has(id),
  )
  await Promise.all(
    unknownIds.map(async (id) => {
      try {
        map.set(id, await get<Script>(`/scripts/${encodeURIComponent(id)}`))
      } catch {
        // 脚本已删除 / 拉取失败：跳过该项，交给运行时后端报错
        map.set(id, null)
      }
    }),
  )
  return map
}

async function refreshParamGaps(): Promise<void> {
  if (queue.items.length === 0) {
    paramGaps.value = []
    return
  }
  const map = await loadScriptMap()
  paramGaps.value = queueParamGaps(queue.items, map)
}

/** 队列内容或覆盖值变化时重算缺口（运行中不反复请求）。 */
watch(
  () => queue.items.map((item) => `${item.uid}:${JSON.stringify(item.variables)}`).join('|'),
  () => {
    if (queue.isActive) return
    void refreshParamGaps()
  },
  { immediate: true },
)

/** 运行队列：先预检必填参数，有缺失先弹窗，补齐后再启动。 */
async function handleRunQueue(): Promise<void> {
  if (!canRun.value || resolvingParams.value) return
  resolvingParams.value = true
  try {
    await refreshParamGaps()
    if (paramGaps.value.length > 0) {
      queueParamsOpen.value = true
      return
    }
    await startQueue()
  } finally {
    resolvingParams.value = false
  }
}

function openParamDialog(): void {
  if (paramGaps.value.length === 0) {
    void refreshParamGaps().then(() => {
      if (paramGaps.value.length > 0) queueParamsOpen.value = true
    })
    return
  }
  queueParamsOpen.value = true
}

/** 弹窗保存：写入队列项变量；选择「保存并运行」时重新走一次预检再启动。 */
function applyQueueParams(values: Record<string, Record<string, string>>, run: boolean): void {
  for (const [uid, draft] of Object.entries(values)) {
    const item = queue.items.find((entry) => entry.uid === uid)
    if (!item) continue
    queue.setItemVariables(uid, mergeQueueParamDraft(item.variables, draft))
  }
  queueParamsOpen.value = false
  if (run) void handleRunQueue()
  else void refreshParamGaps()
}

const selectedItem = computed<QueueItem | null>(() => queue.selectedItem)
const selectedScript = useScript(computed(() => selectedItem.value?.scriptId))
const selectedScriptData = computed<Script | null>(() => selectedScript.data.value ?? null)

const queuedIds = computed(() => queue.items.map((item) => item.scriptId))

const recentQuery = useRuns({ limit: 3, offset: 0 })
const recentRuns = computed(() => recentQuery.data.value?.items ?? [])


const canRun = computed(
  () => canStart.value && !queue.isEmpty && Boolean(props.serial) && !queue.isActive,
)

const queueStopping = computed(() => runStatus.value === 'stopping')

const queueButtonLabel = computed(() => {
  if (starting.value) return '启动中…'
  if (queue.isActive) {
    const state = paused.value ? '已暂停' : queueStopping.value ? '停止中' : '运行中'
    return `${state} · ${currentStepLabel.value}`
  }
  return '运行队列'
})

const queueHint = computed(() => {
  if (queue.isActive) {
    if (paused.value) return '已暂停：在镜像左下继续，或停止。'
    if (queueStopping.value) return '正在停止：等当前节点收尾，随后结束队列。'
    return '运行中：在镜像左下暂停 / 停止。'
  }
  const base = '按添加顺序执行 · 失败即停 · 每个脚本开始时确认参数'
  return props.serial ? base : `${base}（先选择设备）`
})

const selectedVariables = computed<Array<{ name: string; value: string }>>(() => {
  const item = selectedItem.value
  if (!item) return []
  const defaults = scriptVariableDefaults(selectedScriptData.value)
  const merged: Record<string, string> = { ...defaults }
  for (const [name, value] of Object.entries(item.variables)) {
    if (defaults[name] !== undefined || value !== '') merged[name] = value
  }
  return Object.entries(merged).map(([name, value]) => ({ name, value }))
})

function itemMeta(item: QueueItem): string {
  const vars = item.variableCount > 0 ? `${item.variableCount} 变量` : '无变量'
  return `${item.stepCount} 步 · ${vars}`
}

/** 队列项状态展示：运行中 cyan、已完成绿、排队中黄、已停止/已取消红。 */
function itemStatus(item: QueueItem): { label: string; tone: 'gray' | 'blue' | 'green' | 'red' | 'amber' | 'cyan' } {
  switch (item.status) {
    case 'running':
      return { label: '运行中', tone: 'cyan' }
    case 'passed':
      return { label: '已完成', tone: 'green' }
    case 'partial':
      return { label: '部分通过', tone: 'amber' }
    case 'failed':
      return { label: '失败', tone: 'red' }
    case 'stopped':
      return { label: '已停止', tone: 'red' }
    case 'skipped':
      return { label: '已取消', tone: 'red' }
    case 'pending':
      return queue.isActive ? { label: '排队中', tone: 'amber' } : { label: '待运行', tone: 'gray' }
    default:
      return { label: '待运行', tone: 'gray' }
  }
}

function addScripts(scripts: Script[]): void {
  const added = queue.add(
    scripts.map((script) => ({
      scriptId: script.id,
      scriptName: script.name || script.id,
      stepCount: script.step_count ?? script.data?.steps?.length ?? 0,
      variableCount: Object.keys(script.data?.variables ?? {}).length,
    })),
  )
  // 入队即预检：新增脚本若必填变量为空，直接弹窗一次列全，避免排到一半才失败。
  if (added.length === 0) return
  const map = new Map<string, Script | null>(scripts.map((script) => [script.id, script]))
  const addedGaps = queueParamGaps(added, map)
  if (addedGaps.length > 0) {
    paramGaps.value = addedGaps
    queueParamsOpen.value = true
  }
}

function removeItem(item: QueueItem): void {
  queue.remove(item.uid)
}

/** 上移/下移：顺序即执行顺序，运行中禁用（store 里也有兜底守卫）。 */
function moveItem(item: QueueItem, delta: number): void {
  queue.move(item.uid, delta)
}

function clearQueue(): void {
  queue.clear()
}

function selectItem(item: QueueItem): void {
  // 运行中固定选中当前项，避免右侧变量/参数面板跟着手动点击漂走。
  if (queue.isActive && item.uid !== queue.currentUid) return
  queue.select(item.uid)
}

function openParams(): void {
  if (!selectedItem.value) return
  paramsOpen.value = true
}

function saveParams(variables: Record<string, string>): void {
  const item = selectedItem.value
  if (!item) return
  queue.setItemVariables(item.uid, variables)
}

function openRun(runId: number): void {
  emit('openRun', runId)
}
</script>

<template>
  <div class="console-auto">
    <!-- 运行队列 -->
    <section class="console-sect">
      <div class="console-sect-head">
        <span class="console-sect-title">运行队列</span>
        <span class="tag mono">{{ queue.items.length }}</span>
        <span class="spacer" />
        <button
          type="button"
          class="console-icon-text-btn"
          :disabled="queue.isActive"
          @click="addOpen = true"
        >
          <SignalIcon name="plus" :size="12" /> 添加脚本
        </button>
      </div>

      <div v-if="queue.isEmpty" class="console-queue-empty">
        队列为空 · 添加脚本，可一次选多个
      </div>

      <div v-else class="console-queue-list">
        <div
          v-for="(item, index) in queue.items"
          :key="item.uid"
          :class="['console-queue-item', { 'is-active': item.uid === queue.selectedUid, 'is-current': item.uid === queue.currentUid }]"
          role="button"
          tabindex="0"
          @click="selectItem(item)"
          @keydown.enter.prevent="selectItem(item)"
        >
          <span class="qi-order">{{ index + 1 }}</span>
          <span class="qi-main">
            <span class="qi-name" :title="item.scriptName">{{ item.scriptName }}</span>
            <span class="qi-meta">{{ itemMeta(item) }}</span>
          </span>
          <span :class="['tag', itemStatus(item).tone]" aria-live="polite">
            {{ itemStatus(item).label }}
          </span>
          <span class="qi-move-group">
            <button
              type="button"
              class="qi-move"
              title="上移（提前执行）"
              aria-label="上移"
              :disabled="queue.isActive || index === 0"
              @click.stop="moveItem(item, -1)"
            >
              <SignalIcon name="arrow-up" :size="11" />
            </button>
            <button
              type="button"
              class="qi-move"
              title="下移（延后执行）"
              aria-label="下移"
              :disabled="queue.isActive || index === queue.items.length - 1"
              @click.stop="moveItem(item, 1)"
            >
              <SignalIcon name="arrow-down" :size="11" />
            </button>
          </span>
          <button
            type="button"
            class="qi-remove"
            title="移出队列"
            aria-label="移出队列"
            :disabled="queue.isActive"
            @click.stop="removeItem(item)"
          >
            <SignalIcon name="x" :size="12" />
          </button>
        </div>
      </div>

      <div class="console-queue-actions">
        <el-button
          class="run-btn"
          type="primary"
          size="small"
          :disabled="!canRun"
          :loading="starting || resolvingParams"
          @click="handleRunQueue()"
        >
          <SignalIcon v-if="!queue.isActive" name="play" :size="13" />
          <span v-else class="dot" :class="paused ? 'paused' : 'live'" />
          {{ queueButtonLabel }}
        </el-button>
        <el-button
          size="small"
          text
          class="queue-clear"
          :disabled="queue.isActive || queue.isEmpty"
          @click="clearQueue()"
        >
          <SignalIcon name="trash" :size="13" /> 清空
        </el-button>
      </div>
      <p v-if="startError" class="inline-error" style="margin-top: 6px">{{ startError }}</p>
      <p
        v-if="!queue.isActive && missingParamCount > 0"
        class="console-param-warn"
        aria-live="polite"
      >
        {{ missingParamCount }} 个脚本缺少必填运行参数
        <button type="button" class="console-inline-link" @click="openParamDialog">去补齐</button>
      </p>
      <p class="console-hint" aria-live="polite">{{ queueHint }}</p>
    </section>

    <!-- 运行变量 -->
    <section class="console-sect">
      <div class="console-sect-head">
        <span class="console-sect-title">运行变量</span>
        <span class="console-xs console-vars-script">{{ selectedItem?.scriptName || '未选择队列项' }}</span>
        <span class="spacer" />
        <button
          v-if="selectedVariables.length > 0"
          type="button"
          class="console-icon-text-btn"
          :disabled="queue.isActive || !selectedItem"
          @click="openParams()"
        >
          编辑
        </button>
        <button
          type="button"
          class="console-icon-text-btn"
          :disabled="!selectedItem"
          @click="varsOpen = !varsOpen"
        >
          根变量
        </button>
      </div>

      <div v-if="!selectedItem" class="console-hint" style="margin-top: 0">
        添加脚本后在这里确认运行参数。
      </div>
      <template v-else>
        <div v-if="selectedVariables.length > 0" class="console-varline">
          <span v-for="variable in selectedVariables" :key="variable.name" class="console-varchip">
            {{ variable.name }}
            <b>{{ displayVariableValue(variable.value) }}</b>
          </span>
        </div>
        <div v-else class="console-hint" style="margin-top: 0">该脚本无运行变量</div>
        <RootVariablesPanel v-if="varsOpen" style="margin-top: 8px" />
        <p class="console-hint">运行到该脚本时确认参数；必填为空会拦截。</p>
      </template>
    </section>

    <!-- 最近运行 -->
    <section class="console-sect">
      <div class="console-sect-head">
        <span class="console-sect-title">最近运行</span>
        <span class="console-xs" style="margin-left: auto">{{ recentRuns.length }} 条</span>
      </div>

      <p v-if="recentRuns.length === 0" class="console-hint" style="margin-top: 0">
        {{ recentQuery.isPending.value ? '加载中…' : '还没有运行记录' }}
      </p>

      <button
        v-for="run in recentRuns"
        :key="run.id"
        type="button"
        class="console-runitem"
        @click="openRun(run.id)"
      >
        <span class="rn">#{{ run.id }}</span>
        <span class="rt">{{ formatRelative(run.started_at || run.created_at) }}</span>
        <StatusTag :tone="runStatusMeta(run.status).tone">
          {{ runStatusMeta(run.status).label }}
        </StatusTag>
      </button>
    </section>

    <!-- AI 占位（不接接口） -->
    <section class="console-sect console-auto-foot">
      <div class="console-ai-card">
        <div class="console-ai-head">
          <span class="console-ai-ico"><SignalIcon name="sparkles" :size="14" /></span>
          <span>
            <span class="console-ai-title">AI 助手 <span class="tag violet">即将上线</span></span>
            <span class="console-ai-sub">用自然语言生成脚本、分析失败、解释日志。</span>
          </span>
        </div>
        <div class="console-ai-actions">
          <button type="button" disabled title="即将上线">生成脚本</button>
          <button type="button" disabled title="即将上线">分析失败</button>
          <button type="button" disabled title="即将上线">解释日志</button>
        </div>
      </div>
    </section>

    <AddScriptsDialog
      :open="addOpen"
      :queued-ids="queuedIds"
      @close="addOpen = false"
      @add="addScripts"
    />
    <QueueItemParamsDialog
      :open="paramsOpen"
      :script="selectedScriptData"
      :variables="selectedItem?.variables ?? {}"
      @close="paramsOpen = false"
      @save="saveParams"
    />
    <QueueParamsDialog
      :open="queueParamsOpen"
      :gaps="paramGaps"
      @close="queueParamsOpen = false"
      @save="applyQueueParams"
    />
  </div>
</template>

<style scoped>
.console-auto {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  overflow-y: auto;
}

.console-vars-script {
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

</style>