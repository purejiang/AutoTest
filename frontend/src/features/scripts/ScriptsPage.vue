<script setup lang="ts">
// 脚本列表（v0.3 工具栏式）：切换在左 / 搜索在右 / 来源 chips 在切换下方。
// 列表能力（搜索、分页、新建、导入、导出、复制、删除、来源录制）全部保留；
// 运行入口统一走控制台队列（RunQueue.add → /console）。
import { useDebounceFn } from '@vueuse/core'
import { ElMessage, ElMessageBox } from 'element-plus'
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { describeApiError } from '@/api/client'
import { useRuns } from '@/api/runs'
import {
  exportScript,
  useBulkDeleteScripts,
  useCreateScript,
  useDeleteScript,
  useDuplicateScript,
  useImportScript,
  useScripts,
} from '@/api/scripts'
import { safeParseJson } from '@/lib/format'
import { notifyBulkDeleteResult } from '@/lib/bulk'
import { useRunQueueStore } from '@/stores/runQueue'
import type { Recording, Script } from '@/types/api'
import AppTabs from '@/components/AppTabs.vue'
import type { AppTabItem } from '@/components/appTabs'
import Notice from '@/components/Notice.vue'
import SignalIcon from '@/components/SignalIcon.vue'

import CreateRecordingDialog from '@/features/recorder/CreateRecordingDialog.vue'
import { scriptStepCount } from './nodeDefaults'
import {
  averageDurationsByScript,
  filterScriptsBySource,
  SCRIPT_SOURCE_FILTERS,
  type RunDurationSample,
  type ScriptSourceFilter,
} from './lib/scriptList'
import { toggleAllSelection, toggleSelection } from './lib/selection'
import RunHistoryPanel from './RunHistoryPanel.vue'
import ScriptsTable from './ScriptsTable.vue'
import './scripts.css'

type ScriptTab = 'library' | 'runs'

const router = useRouter()
const route = useRoute()
const PAGE_SIZE = 20

const activeTab = computed<ScriptTab>(() => (route.query.tab === 'runs' ? 'runs' : 'library'))

/**
 * 缺省 / 非法 tab 归一到 script library，用 replace 避免污染浏览器历史。
 * tab 切换走 push，因此浏览器前进/后退能回到对应 tab。
 */
watch(
  () => route.query.tab,
  (tab) => {
    if (tab === 'library' || tab === 'runs') return
    void router.replace({ path: '/scripts', query: { ...route.query, tab: 'library' } })
  },
  { immediate: true },
)

function switchTab(tab: ScriptTab): void {
  if (activeTab.value === tab) return
  void router.push({ path: '/scripts', query: { ...route.query, tab } })
}

// ---------------------------------------------------------------- 取数
const searchInput = ref('')
const search = ref('')
const page = ref(1)
const updateSearch = useDebounceFn((value: string) => {
  search.value = value.trim()
  page.value = 1
}, 250)

// tab 数量来自接口 total：脚本用 limit 1 单独取总数，不受当前搜索/分页影响。
const scriptsCountQuery = useScripts(computed(() => ({ limit: 1 })))
const scriptsQuery = useScripts(
  computed(() => ({ query: search.value, limit: PAGE_SIZE, offset: (page.value - 1) * PAGE_SIZE })),
)
const runsCountQuery = useRuns(computed(() => ({ limit: 1 })), { refetchInterval: false })
// 平均耗时的数据源：最近 200 条运行（后端没有统计接口）；只用于列表展示，失败不影响列表。
const recentRunsQuery = useRuns(computed(() => ({ limit: 200 })), { refetchInterval: false })

const createMutation = useCreateScript()
const duplicateMutation = useDuplicateScript()
const deleteMutation = useDeleteScript()
const importMutation = useImportScript()
const bulkDeleteMutation = useBulkDeleteScripts()

const scriptTotal = computed(() => scriptsCountQuery.data.value?.total ?? 0)
const runTotal = computed(() => runsCountQuery.data.value?.total ?? 0)

const scriptTabs = computed<AppTabItem[]>(() => [
  { key: 'library', label: '脚本', count: scriptTotal.value },
  { key: 'runs', label: '运行记录', count: runTotal.value },
])

function onTabChange(key: string): void {
  if (key === 'library' || key === 'runs') switchTab(key)
}

// 进入运行记录 tab（含浏览器前进/后退）时补一次运行总数，避免 tab 数字过期。
watch(activeTab, (tab) => {
  if (tab === 'runs') void runsCountQuery.refetch()
  clearSelection()
})

const scripts = computed(() => scriptsQuery.data.value?.items ?? [])
const filteredTotal = computed(() => scriptsQuery.data.value?.total ?? 0)

// ---------------------------------------------------------------- 来源筛选（仅当前页）
const sourceFilter = ref<ScriptSourceFilter>('all')

const sourceCounts = computed<Record<string, number>>(() => {
  const counts: Record<string, number> = { all: scripts.value.length }
  for (const script of scripts.value) {
    counts[script.source] = (counts[script.source] ?? 0) + 1
  }
  return counts
})

const visibleScripts = computed(() => filterScriptsBySource(scripts.value, sourceFilter.value))

function setSourceFilter(value: ScriptSourceFilter): void {
  if (sourceFilter.value === value) return
  sourceFilter.value = value
  clearSelection()
}

// ---------------------------------------------------------------- 多选
const selectedIds = ref<string[]>([])
const selectedSet = computed(() => new Set(selectedIds.value))
const visibleIds = computed(() => visibleScripts.value.map((script) => script.id))
const selectedScripts = computed(() =>
  visibleScripts.value.filter((script) => selectedSet.value.has(script.id)),
)
/** 当前页原始行数（来源筛选前），表格底部展示「本页显示 X / Y」。 */
const pageRows = computed(() => scripts.value.length)

function clearFilters(): void {
  searchInput.value = ''
  search.value = ''
  page.value = 1
  setSourceFilter('all')
}

function clearSelection(): void {
  selectedIds.value = []
}

function toggleRow(id: string, checked: boolean): void {
  selectedIds.value = toggleSelection(selectedIds.value, id, checked)
}

function toggleAllVisible(checked: boolean): void {
  selectedIds.value = toggleAllSelection(visibleIds.value, selectedIds.value, checked)
}

function onSearchInput(value: string): void {
  clearSelection()
  void updateSearch(value)
}

watch([page, search], () => clearSelection())

// ---------------------------------------------------------------- 平均耗时
const lastRunSamples = computed<RunDurationSample[]>(() =>
  scripts.value.flatMap((script) =>
    script.last_run ? [{ ...script.last_run, script_id: script.id }] : [],
  ),
)
const averageDurations = computed<Record<string, number>>(() =>
  averageDurationsByScript([
    ...(recentRunsQuery.data.value?.items ?? []),
    ...lastRunSamples.value,
  ]),
)

// ---------------------------------------------------------------- 运行（统一走控制台队列）
function enqueueForRun(list: Script[]): number {
  if (list.length === 0) return 0
  const queue = useRunQueueStore()
  // -1 表示队列正在运行（不能追加），调用方给出明确提示而不是「已在队列中」。
  if (queue.isActive) return -1
  const added = queue.add(
    list.map((script) => ({
      scriptId: script.id,
      scriptName: script.name || script.id,
      stepCount: scriptStepCount(script),
      variableCount: Object.keys(script.data?.variables ?? {}).length,
    })),
  )
  for (const script of list) queue.selectScript(script.id)
  return added.length
}

function openConsoleQueue(): void {
  void router.push({ path: '/console', query: { tab: 'auto' } })
}

function runScript(script: Script): void {
  const added = enqueueForRun([script])
  if (added < 0) ElMessage.warning('运行队列正在执行，先停止或等待结束再添加')
  else if (added > 0) ElMessage.success(`已加入队列：${script.name || script.id}`)
  else ElMessage.info('该脚本已在运行队列中，已切到控制台')
  openConsoleQueue()
}

function bulkRun(): void {
  const list = [...selectedScripts.value]
  if (list.length === 0) return
  const added = enqueueForRun(list)
  clearSelection()
  if (added < 0) ElMessage.warning('运行队列正在执行，先停止或等待结束再添加')
  else if (added === list.length) ElMessage.success(`已加入队列 ${added} 个脚本`)
  else ElMessage.info(`已加入队列 ${added} 个，${list.length - added} 个已在队列中`)
  openConsoleQueue()
}

// ---------------------------------------------------------------- 列表行操作
function openEditor(script: Script): void {
  void router.push(`/scripts/${script.id}`)
}

function openRun(runId: number): void {
  void router.push(`/runs/${runId}`)
}

function openOrigin(script: Script): void {
  if (script.origin_recording_id) void router.push(`/recorder/${script.origin_recording_id}`)
}

function onRowClick(row: Script): void {
  openEditor(row)
}

async function copyScriptId(scriptId: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(scriptId)
    ElMessage.success('脚本 ID 已复制')
  } catch {
    ElMessage.error('复制失败，请检查浏览器剪贴板权限')
  }
}

async function handleRowCommand(command: string, script: Script): Promise<void> {
  if (command === 'duplicate') {
    try {
      const created = await duplicateMutation.mutateAsync({ id: script.id })
      ElMessage.success(`已复制为「${created.name}」`)
      await router.push(`/scripts/${created.id}`)
    } catch {
      // 全局错误提示
    }
    return
  }
  if (command === 'export') {
    exportScript(script.id, script.name)
    return
  }
  if (command === 'copy-id') {
    await copyScriptId(script.id)
    return
  }
  if (command === 'origin') {
    openOrigin(script)
    return
  }
  if (command === 'delete') {
    try {
      await ElMessageBox.confirm(
        `删除「${script.name || script.id}」后不可恢复（不会删除历史运行记录）。`,
        '删除脚本',
        { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
      )
    } catch {
      return
    }
    try {
      await deleteMutation.mutateAsync(script.id)
      ElMessage.success(`已删除「${script.name || script.id}」`)
      clearSelection()
    } catch {
      // 全局错误提示
    }
  }
}

// ---------------------------------------------------------------- 批量操作
const batchBusy = ref(false)

async function bulkDuplicate(): Promise<void> {
  const list = [...selectedScripts.value]
  if (list.length === 0 || batchBusy.value) return
  batchBusy.value = true
  let ok = 0
  let failed = 0
  try {
    for (const script of list) {
      try {
        await duplicateMutation.mutateAsync({ id: script.id })
        ok += 1
      } catch {
        failed += 1
      }
    }
  } finally {
    batchBusy.value = false
  }
  clearSelection()
  if (ok > 0) ElMessage.success(`已复制 ${ok} 个脚本`)
  if (failed > 0) ElMessage.error(`${failed} 个脚本复制失败`)
  await refreshScripts()
}

async function bulkExport(): Promise<void> {
  const list = [...selectedScripts.value]
  if (list.length === 0) return
  list.forEach((script, index) => {
    // 多个下载逐个触发，避免浏览器把并发下载合并/拦截。
    window.setTimeout(() => exportScript(script.id, script.name), index * 180)
  })
  ElMessage.success(`正在导出 ${list.length} 个脚本`)
  clearSelection()
}

async function bulkDeleteScripts(): Promise<void> {
  const ids = selectedScripts.value.map((script) => script.id)
  if (ids.length === 0) return
  try {
    await ElMessageBox.confirm(
      `删除选中的 ${ids.length} 个脚本？删除后不可恢复，但不会删除历史运行记录；单条失败不会阻塞其他条。`,
      '批量删除脚本',
      { type: 'warning', confirmButtonText: '删除选中', cancelButtonText: '取消' },
    )
  } catch {
    return
  }
  try {
    const result = await bulkDeleteMutation.mutateAsync(ids)
    notifyBulkDeleteResult(result, '脚本')
    clearSelection()
    await refreshScripts()
  } catch {
    // 全局错误提示
  }
}

// ---------------------------------------------------------------- 刷新 / 运行记录 tab
const runHistoryRef = ref<{ refresh: () => Promise<void> | void; clearSelection: () => void } | null>(
  null,
)
const runsSearchInput = ref('')
const runsSearch = ref('')
const updateRunsSearch = useDebounceFn((value: string) => {
  runsSearch.value = value
}, 250)

function onRunsSearchInput(value: string): void {
  runsSearchInput.value = value
  void updateRunsSearch(value)
}

function refreshRuns(): void {
  void runHistoryRef.value?.refresh()
  void runsCountQuery.refetch()
}

async function refreshScripts(): Promise<void> {
  clearSelection()
  await Promise.all([
    scriptsQuery.refetch(),
    scriptsCountQuery.refetch(),
    recentRunsQuery.refetch(),
  ])
}

// ---------------------------------------------------------------- 新建 / 导入
const manualOpen = ref(false)
const manualName = ref('')
const manualNotes = ref('')
const physicalOpen = ref(false)
const importInput = ref<HTMLInputElement | null>(null)

function openManual(): void {
  manualName.value = ''
  manualNotes.value = ''
  manualOpen.value = true
}

function openMirrorRecord(): void {
  void router.push({ path: '/console', query: { tab: 'manual', manual: 'record' } })
}

function handleCreateCommand(command: string): void {
  if (command === 'mirror') {
    openMirrorRecord()
  } else if (command === 'physical') {
    physicalOpen.value = true
  }
}

async function createManual(): Promise<void> {
  const name = manualName.value.trim()
  if (!name) {
    ElMessage.warning('请输入脚本名称')
    return
  }
  try {
    const script = await createMutation.mutateAsync({ name, notes: manualNotes.value.trim() })
    ElMessage.success('脚本已创建')
    manualOpen.value = false
    await router.push(`/scripts/${script.id}`)
  } catch {
    // 全局错误提示
  }
}

function onPhysicalCreated(recording: Recording): void {
  void router.push(`/recorder/${recording.id}`)
}

function triggerImport(): void {
  importInput.value?.click()
}

async function handleImportFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  let text: string
  try {
    text = await file.text()
  } catch {
    ElMessage.error('读取文件失败')
    return
  }
  const parsed = safeParseJson<unknown>(text)
  if (!parsed.ok) {
    ElMessage.error(`JSON 解析失败：${parsed.error}`)
    return
  }
  try {
    const script = await importMutation.mutateAsync({ data: parsed.value })
    ElMessage.success(`导入成功：${script.name}`)
    await router.push(`/scripts/${script.id}`)
  } catch {
    // 全局错误提示
  }
}
</script>

<template>
  <div class="page scripts-page">
    <h1 class="visually-hidden">脚本</h1>

    <div class="scripts-toolbar">
      <AppTabs
        :model-value="activeTab"
        :items="scriptTabs"
        variant="segmented"
        aria-label="脚本视图"
        @update:model-value="onTabChange"
      />
      <span class="spacer" />

      <template v-if="activeTab === 'library'">
        <div class="scripts-search">
          <el-input
            v-model="searchInput"
            placeholder="搜索脚本"
            clearable
            @update:model-value="onSearchInput"
          >
            <template #prefix><SignalIcon name="search" :size="13" /></template>
          </el-input>
        </div>
        <span class="scripts-toolbar-sep" aria-hidden="true" />
        <el-tooltip content="导入 JSON" placement="bottom">
          <button
            class="icon-btn"
            type="button"
            aria-label="导入 JSON"
            @click="triggerImport"
          >
            <SignalIcon name="download" :size="15" />
          </button>
        </el-tooltip>
        <el-tooltip content="刷新脚本列表" placement="bottom">
          <button
            class="icon-btn"
            :class="{ 'is-spinning': scriptsQuery.isFetching.value }"
            type="button"
            aria-label="刷新脚本列表"
            @click="refreshScripts"
          >
            <SignalIcon name="refresh" :size="15" />
          </button>
        </el-tooltip>
        <el-dropdown
          split-button
          type="primary"
          trigger="click"
          @click="openManual"
          @command="handleCreateCommand"
        >
          <span class="btn-with-icon"><SignalIcon name="plus" :size="14" />新建脚本</span>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="mirror">从镜像录制</el-dropdown-item>
              <el-dropdown-item command="physical">从真机录制</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </template>

      <template v-else>
        <div class="scripts-search">
          <el-input
            v-model="runsSearchInput"
            placeholder="搜索脚本 / 设备"
            clearable
            @update:model-value="onRunsSearchInput"
          >
            <template #prefix><SignalIcon name="search" :size="13" /></template>
          </el-input>
        </div>
        <el-tooltip content="刷新运行记录" placement="bottom">
          <button class="icon-btn" type="button" aria-label="刷新运行记录" @click="refreshRuns">
            <SignalIcon name="refresh" :size="15" />
          </button>
        </el-tooltip>
      </template>

      <input
        ref="importInput"
        type="file"
        accept=".json,application/json"
        hidden
        @change="handleImportFile"
      />
    </div>

    <template v-if="activeTab === 'library'">
      <div class="scripts-filters">
        <div class="filter-chips" role="group" aria-label="按来源筛选">
          <button
            v-for="option in SCRIPT_SOURCE_FILTERS"
            :key="option.value"
            type="button"
            :class="['filter-chip', { active: sourceFilter === option.value }]"
            :aria-pressed="sourceFilter === option.value"
            @click="setSourceFilter(option.value)"
          >
            {{ option.label }}
            <span class="filter-chip-count">{{ sourceCounts[option.value] ?? 0 }}</span>
          </button>
        </div>
        <span class="spacer" />
        <span class="hint filter-page-hint">来源筛选仅作用于当前页（{{ scripts.length }} 条）</span>
      </div>

      <Notice v-if="scriptsQuery.isError.value" severity="danger" title="脚本列表加载失败">
        <div class="row wrap">
          <span>{{ describeApiError(scriptsQuery.error.value) }}</span>
          <el-button size="small" @click="refreshScripts">重试</el-button>
        </div>
      </Notice>

      <ScriptsTable
        :scripts="visibleScripts"
        :loading="scriptsQuery.isLoading.value"
        :selected-ids="selectedIds"
        :average-durations="averageDurations"
        :total="filteredTotal"
        :page-rows="pageRows"
        :page="page"
        :page-size="PAGE_SIZE"
        :search-active="Boolean(search)"
        :filter-active="sourceFilter !== 'all'"
        :batch-busy="batchBusy"
        :delete-pending="bulkDeleteMutation.isPending.value"
        @toggle-row="toggleRow"
        @toggle-all="toggleAllVisible"
        @update:page="page = $event"
        @open-editor="openEditor"
        @run-script="runScript"
        @open-run="openRun"
        @open-origin="openOrigin"
        @row-command="handleRowCommand"
        @batch-run="bulkRun"
        @batch-duplicate="bulkDuplicate"
        @batch-export="bulkExport"
        @batch-delete="bulkDeleteScripts"
        @clear-selection="clearSelection"
        @create="openManual"
        @import="triggerImport"
        @clear-filters="clearFilters"
      />
    </template>

    <RunHistoryPanel v-else ref="runHistoryRef" :search="runsSearch" />

    <el-dialog v-model="manualOpen" title="新建脚本" width="520px" append-to-body>
      <el-form label-position="top" size="small">
        <el-form-item label="脚本名称" required>
          <el-input
            v-model="manualName"
            placeholder="例如：登录并打开设置"
            maxlength="200"
            @keyup.enter="createManual"
          />
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="manualNotes" type="textarea" :rows="2" placeholder="可选" />
        </el-form-item>
        <div class="hint">创建后进入编辑器，默认带一个 click 节点（由后端 empty_script 提供）。</div>
      </el-form>
      <template #footer>
        <el-button @click="manualOpen = false">取消</el-button>
        <el-button type="primary" :loading="createMutation.isPending.value" @click="createManual">
          创建并编辑
        </el-button>
      </template>
    </el-dialog>

    <CreateRecordingDialog
      :open="physicalOpen"
      mode="physical"
      @close="physicalOpen = false"
      @created="onPhysicalCreated"
    />
  </div>
</template>

<style scoped>
.scripts-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.scripts-search {
  width: min(240px, 40vw);
}

.scripts-toolbar-sep {
  width: 1px;
  height: 18px;
  background: var(--line);
}

.btn-with-icon {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.icon-btn.is-spinning .signal-ic {
  animation: spin 1s linear infinite;
}

.scripts-filters {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-height: 24px;
}

.filter-chips {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.filter-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 9px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: transparent;
  color: var(--muted);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
}

.filter-chip:hover {
  color: var(--ink);
  background: var(--surface-2);
}

.filter-chip.active {
  border-color: var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent-ink);
  font-weight: 600;
}

.filter-chip-count {
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 9.5px;
}

.filter-chip.active .filter-chip-count {
  color: var(--accent-ink-soft);
}

.filter-page-hint {
  white-space: nowrap;
}



</style>