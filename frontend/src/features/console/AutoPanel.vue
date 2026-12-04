<script setup lang="ts">
import { MagicStick, Refresh, Search, VideoPlay } from '@element-plus/icons-vue'
import { useDebounceFn } from '@vueuse/core'
import { useQueryClient } from '@tanstack/vue-query'
import { ElMessage } from 'element-plus'
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'

import { describeApiError, get } from '@/api/client'
import { runKeys, useActiveRun, useRun, useRuns, useStartRun } from '@/api/runs'
import { useScripts } from '@/api/scripts'
import { useRootVariables } from '@/api/variables'
import type { Device, Run, Script } from '@/types/api'
import { isActiveRunStatus, isTerminalRunStatus, runStatusMeta } from '@/lib/format'
import {
  collectUsedVariables,
  declaredVariables,
  loadRememberedRunVars,
  missingVariables,
} from '@/lib/scriptVars'
import { useUiStore } from '@/stores/ui'
import StatusTag from '@/components/StatusTag.vue'

import RecentRunsCard from '@/features/runs/RecentRunsCard.vue'
import RecentRunsList from '@/features/runs/RecentRunsList.vue'
import RunMonitor from '@/features/runs/RunMonitor.vue'

import RootVariablesPanel from './RootVariablesPanel.vue'
import RunParamsDialog from './RunParamsDialog.vue'
import Notice from '@/components/Notice.vue'

const props = defineProps<{
  serial: string | null
  device: Device | null
  /** 设备列表首次加载是否结束（避免加载中误报“没有设备”）。 */
  devicesReady?: boolean
}>()

const emit = defineEmits<{
  'running-change': [active: boolean, paused: boolean]
}>()

const router = useRouter()
const ui = useUiStore()
const queryClient = useQueryClient()

// ---------------------------------------------------------------- 脚本列表
const searchInput = ref('')
const search = ref('')
const applySearch = useDebounceFn((value: string) => {
  search.value = value.trim()
}, 250)

const scriptsQuery = useScripts(computed(() => ({ query: search.value, limit: 100, offset: 0 })))
const scripts = computed<Script[]>(() => scriptsQuery.data.value?.items ?? [])
const total = computed(() => scriptsQuery.data.value?.total ?? scripts.value.length)

function onSearchInput(value: string): void {
  void applySearch(value)
}

function clearSearch(): void {
  searchInput.value = ''
  void applySearch('')
}

function refreshScripts(): void {
  void scriptsQuery.refetch()
}

function openScript(script: Script): void {
  void router.push(`/scripts/${encodeURIComponent(script.id)}`)
}

// ---------------------------------------------------------------- 根变量 / 运行参数
const varsOpen = ref(false)
// 与 RootVariablesPanel 共用同一 query key；这里只用于运行参数弹窗的引用预填。
const rootQuery = useRootVariables()
const rootVariables = computed<Record<string, string>>(
  () => rootQuery.data.value?.variables ?? {},
)
const rootVariablesCount = computed(() => Object.keys(rootVariables.value).length)

const paramsOpen = ref(false)
const paramsScript = ref<Script | null>(null)
const paramsStarting = ref(false)

/** 有声明变量 / 步骤里用到但未声明 / 有上次记住的覆盖 -> 先弹运行参数（根变量本身不弹窗）。 */
function needsRunParams(script: Script): boolean {
  const defaults = declaredVariables(script.data?.variables)
  const used = collectUsedVariables(script.data?.steps ?? [])
  const missing = missingVariables(defaults, used)
  const remembered = loadRememberedRunVars(script.id)
  return (
    Object.keys(defaults).length > 0 ||
    missing.length > 0 ||
    Object.keys(remembered).length > 0
  )
}

function openRunParams(script: Script): void {
  paramsScript.value = script
  paramsOpen.value = true
}

async function fetchScript(scriptId: string): Promise<Script | null> {
  try {
    return await get<Script>(`/scripts/${encodeURIComponent(scriptId)}`)
  } catch (error) {
    ElMessage.error(describeApiError(error))
    return null
  }
}

// ---------------------------------------------------------------- 运行
const startMutation = useStartRun()
const startingId = ref<string | null>(null)
const startingPending = ref(false)
const pendingWarnedId = ref<string | null>(null)

type AutoView = 'scripts' | 'recent' | 'monitor'

const runId = ref<number | null>(ui.activeRunId)
const runScriptId = ref<string | null>(ui.activeRunScriptId)
const runStatus = ref(ui.activeRunStatus)
const view = ref<AutoView>(
  ui.activeRunId !== null && ui.monitorVisible && isActiveRunStatus(ui.activeRunStatus) ? 'monitor' : 'scripts',
)

const runMeta = computed(() => runStatusMeta(runStatus.value))
const recentQuery = useRuns(computed(() => ({ limit: 20, offset: 0 })), { refetchInterval: 5000 })
const recentRuns = computed<Run[]>(() => recentQuery.data.value?.items ?? [])
const recentError = computed(() =>
  recentQuery.isError.value ? describeApiError(recentQuery.error.value) : null,
)
const activeScriptName = computed(() => {
  const id = runId.value
  if (id === null) return ''
  return (
    recentRuns.value.find((run) => run.id === id)?.script_name ||
    scripts.value.find((script) => script.id === runScriptId.value)?.name ||
    runScriptId.value ||
    ''
  )
})

// 刷新页面后 Pinia 会重置，但后端运行还在；重新挂载时按当前设备找回活跃运行并恢复监控。
const activeRunQuery = useActiveRun(computed(() => props.serial), {
  enabled: computed(() => !isActiveRunStatus(runStatus.value)),
})

// 兜底：监控组件只在 view === 'monitor' 时挂载，且实时状态靠 WS；一旦 WS 断线/丢终态事件
// （或用户退回列表导致监控卸载），右侧会一直显示「运行中」，要刷新页面才恢复。
// 这里复用同一个 run 详情查询（与 RunMonitor 共享缓存，不额外请求），轮询到终态就收尾。
const monitorRunQuery = useRun(computed(() => runId.value ?? undefined))
watch(
  () => monitorRunQuery.data.value ?? null,
  (run) => {
    if (!run || runId.value === null || run.id !== runId.value) return
    const status = run.status
    if (!status) return
    if (isTerminalRunStatus(status)) {
      handleRunStatusChange(status)
      return
    }
    if (isActiveRunStatus(status) && status !== runStatus.value) {
      runStatus.value = status
      emitRunningState(status)
    }
  },
)
watch(
  () => activeRunQuery.data.value?.run ?? null,
  (active) => {
    if (!active || runId.value === active.id) return
    if (runId.value !== null && isActiveRunStatus(runStatus.value)) return
    runId.value = active.id
    runScriptId.value = active.script_id
    runStatus.value = active.status
    view.value = 'monitor'
    emitRunningState(runStatus.value)
  },
  { immediate: true },
)

function emitRunningState(status: string): void {
  emit('running-change', isActiveRunStatus(status), status === 'paused')
}

// 暂停/运行中切到别的页面再回来，控制台组件会重新挂载；把当前 run 和监控可见性写进
// Pinia，重新挂载时恢复，避免运行还在但监控入口消失。
watch(
  [runId, runScriptId, runStatus] as const,
  ([id, scriptId, status]) => {
    if (id === null || !isActiveRunStatus(status)) {
      ui.setActiveRun(null, null, '')
      return
    }
    ui.setActiveRun(id, scriptId, status)
  },
  { immediate: true },
)
watch(view, (value) => ui.setMonitorVisible(value === 'monitor'), { immediate: true })

function refreshRunData(): void {
  void scriptsQuery.refetch()
  void queryClient.invalidateQueries({ queryKey: runKeys.all })
}

async function startScript(scriptId: string, variables: Record<string, string>): Promise<boolean> {
  if (!props.serial) {
    ElMessage.warning('请先在控制台选择一台设备')
    return false
  }
  if (runId.value !== null && isActiveRunStatus(runStatus.value)) {
    ElMessage.warning('已有运行进行中，请先停止或等待其结束。')
    view.value = 'monitor'
    return false
  }
  const hasVariables = Object.keys(variables).length > 0

  startingId.value = scriptId
  try {
    const run = await startMutation.mutateAsync({
      script_id: scriptId,
      serial: props.serial,
      variables: hasVariables ? variables : undefined,
    })
    runId.value = run.id
    runScriptId.value = scriptId
    runStatus.value = run.status || 'queued'
    view.value = 'monitor'
    emitRunningState(runStatus.value)
    ElMessage.success(`已创建运行 #${run.id}`)
    return true
  } catch {
    // 全局错误提示
    return false
  } finally {
    startingId.value = null
  }
}

/** 点「运行」：需要参数（声明/缺失/上次覆盖）就弹窗，否则直接启动；根变量由后端解析。 */
async function requestRun(script: Script): Promise<boolean> {
  if (needsRunParams(script)) {
    openRunParams(script)
    return true
  }
  return startScript(script.id, {})
}

async function runScript(script: Script): Promise<void> {
  await requestRun(script)
}

async function startFromParams(overrides: Record<string, string>): Promise<void> {
  const script = paramsScript.value
  if (!script) return
  paramsStarting.value = true
  try {
    const started = await startScript(script.id, overrides)
    if (started) paramsOpen.value = false
  } finally {
    paramsStarting.value = false
  }
}

function handleRunStatusChange(status: string): void {
  if (isTerminalRunStatus(status) && runId.value === null) return
  runStatus.value = status
  emitRunningState(status)
  if (isActiveRunStatus(status)) return

  const finishedId = runId.value
  runId.value = null
  runScriptId.value = null
  runStatus.value = ''
  view.value = 'recent'
  ui.setActiveRun(null, null, '')
  ui.setMonitorVisible(false)
  void queryClient.invalidateQueries({ queryKey: runKeys.all })
  void recentQuery.refetch()
  if (finishedId !== null) {
    const meta = runStatusMeta(status)
    if (status === 'succeeded') ElMessage.success(`运行 #${finishedId} 已完成（${meta.label}）`)
    else ElMessage.warning(`运行 #${finishedId} 已结束（${meta.label}）`)
  }
}

function backToList(): void {
  view.value = 'scripts'
  refreshRunData()
}

function openRecent(): void {
  view.value = 'recent'
}

function openScripts(): void {
  view.value = 'scripts'
}

function openRun(id: number): void {
  void router.push(`/runs/${id}`)
}

function openAllRuns(): void {
  void router.push('/scripts?tab=runs')
}

function refreshRecent(): void {
  void recentQuery.refetch()
}

function openLive(run: Run): void {
  if (!isActiveRunStatus(run.status)) return
  runId.value = run.id
  runScriptId.value = run.script_id
  runStatus.value = run.status
  view.value = 'monitor'
  emitRunningState(run.status)
}

/**
 * 脚本页/编辑器带来的待运行 id：有设备才启动；无设备时保留 pending，
 * 等用户在控制台选中设备、serial 变化后自动启动。需要参数的脚本会先弹运行参数。
 */
watch(
  () => [ui.pendingRunScriptId, props.serial, props.devicesReady] as const,
  async ([scriptId, serial, devicesReady]) => {
    if (!scriptId) {
      pendingWarnedId.value = null
      return
    }
    if (!serial) {
      // 设备列表还在加载：先等一等，加载结束后仍无设备再提示并保留 pending。
      if (!devicesReady) return
      if (pendingWarnedId.value !== scriptId) {
        pendingWarnedId.value = scriptId
        ElMessage.warning('待运行脚本已保留：选择设备后会自动开始。')
      }
      return
    }
    if (startingPending.value) return
    startingPending.value = true
    try {
      const script = scripts.value.find((item) => item.id === scriptId) ?? (await fetchScript(scriptId))
      ui.setPendingRunScriptId(null)
      if (!script) return
      await requestRun(script)
    } finally {
      startingPending.value = false
    }
  },
  { immediate: true },
)
</script>

<template>
  <div class="auto-panel">
    <div v-show="view === 'scripts'" class="auto-list">
      <div class="auto-head">
        <h2>脚本</h2>
        <span class="count-pill">{{ total }}</span>
        <span class="spacer" />
        <el-button size="small" text :class="{ active: varsOpen }" @click="varsOpen = !varsOpen"
          >根变量<span v-if="rootVariablesCount > 0">（{{ rootVariablesCount }}）</span></el-button
        >
        <el-tooltip content="刷新脚本列表" placement="bottom">
          <el-button
            size="small"
            :icon="Refresh"
            circle
            :loading="scriptsQuery.isFetching.value"
            @click="refreshScripts"
          />
        </el-tooltip>
      </div>

      <el-input
        v-model="searchInput"
        class="auto-search"
        size="small"
        placeholder="搜索脚本"
        :prefix-icon="Search"
        clearable
        @input="onSearchInput"
        @clear="clearSearch"
      />

      <RootVariablesPanel v-if="varsOpen" class="vars-panel" />

      <div v-if="runId !== null && isActiveRunStatus(runStatus)" class="active-run-bar">
        <StatusTag :tone="runMeta.tone">{{ runMeta.label }}</StatusTag>
        <span class="active-run-text" :title="activeScriptName">
          当前运行 #{{ runId }}<template v-if="activeScriptName"> · {{ activeScriptName }}</template>
        </span>
        <el-button size="small" text @click="view = 'monitor'">查看实时</el-button>
      </div>

      <RecentRunsCard
        :runs="recentRuns"
        :loading="recentQuery.isLoading.value"
        :error="recentError"
        @more="openRecent"
        @open-run="openRun"
      />

      <Notice v-if="scriptsQuery.isError.value" severity="danger" title="脚本列表加载失败">
        {{ describeApiError(scriptsQuery.error.value) }}
      </Notice>

      <div v-else-if="scriptsQuery.isLoading.value" class="script-loading">
        <el-skeleton :rows="4" animated />
      </div>

      <div v-else class="script-list">
        <div v-for="script in scripts" :key="script.id" class="script-row">
          <button
            type="button"
            class="script-title"
            :title="script.name || script.id"
            @click="openScript(script)"
          >
            {{ script.name || script.id }}
          </button>
          <el-button
            class="run-params-btn"
            text
            size="small"
            title="带变量运行：打开运行参数"
            @click="openRunParams(script)"
          >
            参数
          </el-button>
          <el-button
            class="run-script"
            type="primary"
            size="small"
            :icon="VideoPlay"
            :loading="startingId === script.id"
            :disabled="startMutation.isPending.value || !serial"
            @click="runScript(script)"
          >
            运行
          </el-button>
        </div>
        <el-empty
          v-if="scripts.length === 0"
          :image-size="52"
          :description="search ? `没有匹配「${search}」的脚本` : '还没有脚本，去脚本页创建吧'"
        />
      </div>

      <div class="ai-card">
        <div class="ai-title">
          <el-icon><MagicStick /></el-icon>
          AI 操作
          <span class="tag violet">规划中</span>
        </div>
        <p>用自然语言描述目标，自动规划并执行；当前只预留入口，还没有接入后端能力。</p>
        <div class="ai-actions">
          <el-button size="small" disabled>描述任务生成脚本</el-button>
          <el-button size="small" disabled>AI 实时接管</el-button>
        </div>
      </div>

      <div class="hint auto-foot">
        点击脚本标题进入编辑器；点「运行」直接用当前参数开始，需要换值时用「参数」或运行前弹窗。
      </div>
    </div>

    <RecentRunsList
      v-if="view === 'recent'"
      :runs="recentRuns"
      :loading="recentQuery.isLoading.value"
      :error="recentError"
      @back="openScripts"
      @refresh="refreshRecent"
      @open-run="openRun"
      @open-live="openLive"
      @all="openAllRuns"
    />

    <RunMonitor
      v-if="runId !== null && view === 'monitor'"
      :key="runId ?? 0"
      :run-id="runId"
      :script-id="runScriptId"
      @back="backToList"
      @status-change="handleRunStatusChange"
    />

    <RunParamsDialog
      :open="paramsOpen"
      :script="paramsScript"
      :device-serial="serial"
      :root-variables="rootVariables"
      :starting="paramsStarting"
      @close="paramsOpen = false"
      @start="startFromParams"
    />
  </div>
</template>

<style scoped>
.auto-panel {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}

.auto-list {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  overflow-y: auto;
  padding: 12px;
}

.auto-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 9px;
}

.auto-head h2 {
  margin: 0;
  color: var(--ink);
  font-size: 13px;
  font-weight: 650;
}

.auto-head .el-button.active {
  color: var(--accent);
  background: var(--accent-soft);
}

.auto-search {
  flex: none;
  margin-bottom: 6px;
}

.vars-panel {
  flex: none;
  margin-bottom: 8px;
  padding: 9px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--surface-2);
}

.active-run-bar {
  display: flex;
  align-items: center;
  gap: 7px;
  flex: none;
  margin-bottom: 7px;
  padding: 5px 7px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--surface-2);
}

.active-run-text {
  flex: 1;
  overflow: hidden;
  color: var(--muted);
  font-size: 10.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.script-loading {
  flex: none;
  padding: 4px 0;
}

.script-list {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 2px;
}

.script-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 39px;
  padding: 5px 7px;
  border-radius: 6px;
  background: transparent;
}

.script-row:hover {
  background: var(--surface-2);
}

.script-title {
  flex: 1;
  min-width: 0;
  padding: 0;
  overflow: hidden;
  border: 0;
  background: transparent;
  color: var(--ink);
  font-size: 12px;
  font-weight: 550;
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}

.script-title:hover {
  color: var(--accent);
}

.run-script {
  flex: none;
}

.run-params-btn {
  flex: none;
  color: var(--muted-2);
}

.ai-card {
  flex: none;
  margin-top: 10px;
  padding: 11px;
  border: 1px dashed var(--line-2);
  border-radius: 8px;
  background: linear-gradient(135deg, var(--surface-2), var(--surface));
}

.ai-title {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--ink);
  font-size: 12px;
  font-weight: 600;
}

.ai-title .el-icon {
  color: var(--violet);
}

.ai-card p {
  margin: 5px 0 8px;
  color: var(--muted-2);
  font-size: 10.5px;
  line-height: 1.5;
}

.ai-actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.ai-actions .el-button {
  opacity: 0.55;
}

.auto-foot {
  flex: none;
  margin-top: 10px;
}

@media (max-width: 640px) {
  .auto-list {
    padding: 9px;
  }
}
</style>
