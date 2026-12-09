<script setup lang="ts">
// 脚本列表（v0.3 工具栏式）：页头 title+meta / 切换在左 / 搜索在右 / 运行结果 chips 在下方。
// 列表能力（搜索、分页、新建、导入、导出、复制、删除、来源录制）全部保留；
// 运行入口统一走控制台队列（RunQueue.add → /console）。
import { useDebounceFn } from '@vueuse/core'
import { ElMessage, ElMessageBox } from 'element-plus'
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { describeApiError } from '@/api/client'
import { useProjects } from '@/api/projects'
import { useRuns } from '@/api/runs'
import {
  exportScript,
  useBulkDeleteScripts,
  useBulkUpdateScripts,
  useCreateScript,
  useDeleteScript,
  useDuplicateScript,
  useImportScript,
  useScriptFacets,
  useScripts,
  useScriptTrash,
  useUpdateScript,
} from '@/api/scripts'
import { RUN_STATUS_OPTIONS, safeParseJson } from '@/lib/format'
import { notifyBulkDeleteResult } from '@/lib/bulk'
import { useRunQueueStore } from '@/stores/runQueue'
import type { Project, Recording, Script, ScriptSort } from '@/types/api'
import AppTabs from '@/components/AppTabs.vue'
import type { AppTabItem } from '@/components/appTabs'
import Notice from '@/components/Notice.vue'
import SignalIcon from '@/components/SignalIcon.vue'

import CreateRecordingDialog from '@/features/recorder/CreateRecordingDialog.vue'
import { scriptStepCount } from './nodeDefaults'
import {
  averageDurationsByScript,
  averageStepCount,
  countRunsToday,
  facetResultCounts,
  facetSourceCounts,
  findSubScriptReferenceHint,
  runPassRate,
  SCRIPT_RUN_RESULT_FILTERS,
  SCRIPT_SORT_OPTIONS,
  SCRIPT_SOURCE_FILTERS,
  type RunDurationSample,
  type ScriptRunResultFilter,
  type ScriptSourceFilter,
} from './lib/scriptList'
import {
  facetProjectCounts,
  readLastProject,
  writeLastProject,
  UNASSIGNED_LABEL,
  UNASSIGNED_PROJECT,
  type EnabledFilter,
  type ProjectFilter,
} from './lib/projects'
import { toggleAllSelection, toggleSelection } from './lib/selection'
import { orderedSelection } from '@/lib/orderedSelection'
import MoveToProjectDialog from './MoveToProjectDialog.vue'
import ProjectManagerDialog from './ProjectManagerDialog.vue'
import RunHistoryPanel from './RunHistoryPanel.vue'
import ScriptsTable from './ScriptsTable.vue'
import TrashDrawer from './TrashDrawer.vue'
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

// ---------------------------------------------------------------- 筛选（服务端，分页之前生效）
const resultFilter = ref<ScriptRunResultFilter>('all')
const sourceFilter = ref<ScriptSourceFilter>('all')
const sort = ref<ScriptSort>('updated_desc')
/** 项目下拉里「管理项目…」的哨兵值（不是真实项目，选中即打开弹窗并还原选择）。 */
const MANAGE_PROJECT_OPTION = '__manage__'

/** 项目筛选：'all' / UNASSIGNED_PROJECT（未归类）/ 项目 id；可由 ?project=<id> 深链进入。 */
function projectFromRoute(): ProjectFilter {
  const value = String(route.query.project ?? '')
  return value ? value : 'all'
}
const projectFilter = ref<ProjectFilter>(projectFromRoute())
watch(
  () => route.query.project,
  () => {
    const next = projectFromRoute()
    if (next !== projectFilter.value) projectFilter.value = next
  },
)

// 下拉里的「管理项目…」不是筛选值：打开弹窗后立刻还原上一次的选择。
let projectFilterBeforeManage: ProjectFilter = 'all'
watch(projectFilter, (value, oldValue) => {
  if (value === MANAGE_PROJECT_OPTION) {
    projectFilter.value = projectFilterBeforeManage
    projectManagerOpen.value = true
    return
  }
  projectFilterBeforeManage = value
})
/** 启停筛选：默认全部；chip「已禁用」切到 'false'。 */
const enabledFilter = ref<EnabledFilter>('all')

/**
 * 实际参与筛选的项目值：「管理项目…」是下拉里的动作项，绝不能当成项目 id 发给后端
 * （否则会有一瞬间用 __manage__ 去查脚本 / facets，拿到 404）。
 */
const effectiveProjectFilter = computed<ProjectFilter>(() =>
  projectFilter.value === MANAGE_PROJECT_OPTION ? 'all' : projectFilter.value,
)

// 列表与 facets 共用同一组筛选；「全部」不下发参数（后端默认不过滤）。
const listFilters = computed(() => ({
  query: search.value,
  source: sourceFilter.value === 'all' ? undefined : sourceFilter.value,
  result: resultFilter.value === 'all' ? undefined : resultFilter.value,
  project_id: effectiveProjectFilter.value === 'all' ? undefined : effectiveProjectFilter.value,
  enabled: enabledFilter.value,
}))

// tab 数量来自接口 total：脚本用 limit 1 单独取总数，不受当前搜索/筛选/分页影响。
const scriptsCountQuery = useScripts(computed(() => ({ limit: 1 })))
const scriptsQuery = useScripts(
  computed(() => ({
    ...listFilters.value,
    sort: sort.value,
    limit: PAGE_SIZE,
    offset: (page.value - 1) * PAGE_SIZE,
  })),
)
// chips / 来源下拉的计数：每个维度在「其他筛选生效」的集合上数，所以数字就是点下去的条数。
const facetsQuery = useScriptFacets(listFilters)
const resultCounts = computed(() => facetResultCounts(facetsQuery.data.value))
const sourceCounts = computed(() => facetSourceCounts(facetsQuery.data.value))
const projectCounts = computed(() => facetProjectCounts(facetsQuery.data.value))
const disabledCount = computed(() => facetsQuery.data.value?.enabled?.off ?? 0)
const projectsQuery = useProjects()
const projects = computed<Project[]>(() => projectsQuery.data.value ?? [])
const projectById = computed(() => new Map(projects.value.map((project) => [project.id, project])))
/** 「项目：全部」的计数 = 各项目 + 未归类（在当前其他筛选下）。 */
const projectTotalCount = computed(() => {
  let total = 0
  for (const count of projectCounts.value.values()) total += count
  return total
})
const runsCountQuery = useRuns(computed(() => ({ limit: 1 })), { refetchInterval: false })
// 页头「今日运行 / 通过率」与平均耗时的数据源：最近 200 条运行（后端没有统计接口）。
const recentRunsQuery = useRuns(computed(() => ({ limit: 200 })), { refetchInterval: false })

// 回收站条数（badge）；打开抽屉后恢复/永久删除都会通过 scriptKeys.all 失效刷新。
const trashQuery = useScriptTrash(computed(() => ({ limit: 1 })))
const trashCount = computed(() => trashQuery.data.value?.total ?? 0)
const trashOpen = ref(false)

const createMutation = useCreateScript()
const duplicateMutation = useDuplicateScript()
const deleteMutation = useDeleteScript()
const importMutation = useImportScript()
const bulkDeleteMutation = useBulkDeleteScripts()
// 归属 / 启停（单个与批量都走 bulk-update：单条失败不影响其他，且不改 updated_at）。
const bulkUpdateMutation = useBulkUpdateScripts()
const moveOpen = ref(false)
const moveIds = ref<string[]>([])
const projectManagerOpen = ref(false)

const scriptTotal = computed(() => scriptsCountQuery.data.value?.total ?? 0)
const runTotal = computed(() => runsCountQuery.data.value?.total ?? 0)
const recentRuns = computed(() => recentRunsQuery.data.value?.items ?? [])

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

// ---------------------------------------------------------------- 页头 meta
const todayRunCount = computed(() => countRunsToday(recentRuns.value))
const pageAverageSteps = computed(() => averageStepCount(scripts.value))
const passRate = computed(() => runPassRate(recentRuns.value))
const headerMeta = computed(() => {
  if (activeTab.value === 'runs') {
    const rate = passRate.value === null ? '—' : `${passRate.value}%`
    return `${runTotal.value} 条运行记录 · 今日 ${todayRunCount.value} 次 · 通过率 ${rate}`
  }
  return `${scriptTotal.value} 个脚本 · 今日运行 ${todayRunCount.value} 次 · 平均 ${pageAverageSteps.value} 步/次`
})

// ---------------------------------------------------------------- 筛选交互
// 筛选值变化 = 换了一组结果：回第 1 页并清掉勾选（勾选只对当前可见行有意义）。
watch([sourceFilter, resultFilter, projectFilter, enabledFilter, sort], () => {
  page.value = 1
  clearSelection()
})

function setResultFilter(value: ScriptRunResultFilter): void {
  if (resultFilter.value === value) return
  resultFilter.value = value
}

function setSourceFilter(value: ScriptSourceFilter): void {
  if (sourceFilter.value === value) return
  sourceFilter.value = value
}

/** 「已禁用」chip 是开关：再点一次回到全部。 */
function toggleDisabledFilter(): void {
  enabledFilter.value = enabledFilter.value === 'false' ? 'all' : 'false'
}

const hasActiveFilter = computed(
  () =>
    resultFilter.value !== 'all' ||
    sourceFilter.value !== 'all' ||
    projectFilter.value !== 'all' ||
    enabledFilter.value !== 'all',
)
/** 「筛选」按钮上的角标：收进弹层的两个维度里生效了几个。 */
const extraFilterCount = computed(
  () => (sourceFilter.value !== 'all' ? 1 : 0) + (enabledFilter.value === 'false' ? 1 : 0),
)

function clearFilters(): void {
  searchInput.value = ''
  search.value = ''
  page.value = 1
  resultFilter.value = 'all'
  sourceFilter.value = 'all'
  projectFilter.value = 'all'
  enabledFilter.value = 'all'
  sort.value = 'updated_desc'
  clearSelection()
}

function projectLabel(projectId: string | null | undefined): string {
  return (projectId && projectById.value.get(projectId)?.name) || UNASSIGNED_LABEL
}

// ---------------------------------------------------------------- 多选
const selectedIds = ref<string[]>([])
const visibleIds = computed(() => scripts.value.map((script) => script.id))
// 按「勾选顺序」批量操作：selectedIds 本身就是勾选先后顺序（toggleSelection 追加到末尾），
// 直接 filter 会被重排成列表顺序，用户按顺序勾选后入队顺序就乱了。
const selectedScripts = computed(() => orderedSelection(selectedIds.value, scripts.value))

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

// ---------------------------------------------------------------- 平均耗时 / 子脚本提示
const lastRunSamples = computed<RunDurationSample[]>(() =>
  scripts.value.flatMap((script) =>
    script.last_run ? [{ ...script.last_run, script_id: script.id }] : [],
  ),
)
const averageDurations = computed<Record<string, number>>(() =>
  averageDurationsByScript([...recentRuns.value, ...lastRunSamples.value]),
)
const subScriptHint = computed(() => findSubScriptReferenceHint(scripts.value))

// ---------------------------------------------------------------- 运行（统一走控制台队列）
/**
 * 加入控制台队列。禁用的脚本后端会拒绝运行，所以这里直接跳过并告知数量；
 * 返回 added = -1 表示队列正在执行（不能追加）。
 */
function enqueueForRun(list: Script[]): { added: number; skipped: number } {
  const runnable = list.filter((script) => script.enabled !== false)
  const skipped = list.length - runnable.length
  if (runnable.length === 0) return { added: 0, skipped }
  const queue = useRunQueueStore()
  // -1 表示队列正在运行（不能追加），调用方给出明确提示而不是「已在队列中」。
  if (queue.isActive) return { added: -1, skipped }
  const added = queue.add(
    runnable.map((script) => ({
      scriptId: script.id,
      scriptName: script.name || script.id,
      stepCount: scriptStepCount(script),
      variableCount: Object.keys(script.data?.variables ?? {}).length,
    })),
  )
  for (const script of runnable) queue.selectScript(script.id)
  return { added: added.length, skipped }
}

function openConsoleQueue(): void {
  void router.push({ path: '/console', query: { tab: 'auto' } })
}

function runScript(script: Script): void {
  const { added, skipped } = enqueueForRun([script])
  if (skipped > 0) {
    ElMessage.warning(`「${script.name || script.id}」已禁用，不能运行；先在脚本页重新启用`)
    return
  }
  if (added < 0) ElMessage.warning('运行队列正在执行，先停止或等待结束再添加')
  else if (added > 0) ElMessage.success(`已加入队列：${script.name || script.id}`)
  else ElMessage.info('该脚本已在运行队列中，已切到控制台')
  openConsoleQueue()
}

function bulkRun(): void {
  const list = [...selectedScripts.value]
  if (list.length === 0) return
  const { added, skipped } = enqueueForRun(list)
  clearSelection()
  if (skipped > 0) ElMessage.info(`已跳过 ${skipped} 个已禁用的脚本`)
  const runnable = list.length - skipped
  if (added < 0) ElMessage.warning('运行队列正在执行，先停止或等待结束再添加')
  else if (added > 0) {
    const already = runnable - added
    ElMessage.success(`已加入队列 ${added} 个脚本${already > 0 ? `，${already} 个已在队列中` : ''}`)
    openConsoleQueue()
  } else if (runnable > 0) {
    ElMessage.info('所选脚本都已在运行队列中')
    openConsoleQueue()
  }
}

// ---------------------------------------------------------------- 启停 / 归属
async function setScriptsEnabled(ids: string[], enabled: boolean): Promise<void> {
  if (ids.length === 0) return
  try {
    const result = await bulkUpdateMutation.mutateAsync({ ids, enabled })
    const failed = result.failed.length
    if (result.updated > 0) ElMessage.success(`已${enabled ? '启用' : '禁用'} ${result.updated} 个脚本`)
    if (failed > 0) ElMessage.warning(`${failed} 个脚本操作失败：${result.failed[0]?.message ?? ''}`)
    clearSelection()
  } catch {
    // 全局错误提示
  }
}

/** 禁用前问一句原因（可留空）；原因会显示在徽标提示和运行预检的错误里。 */
async function disableScripts(ids: string[], label: string): Promise<void> {
  let reason = ''
  try {
    const result = await ElMessageBox.prompt(
      `禁用后「${label}」不会出现在控制台的脚本选择器里，也不能运行；被其他脚本引用时，父脚本会在运行前被拦下。可以填写原因（可选）。`,
      '禁用脚本',
      {
        confirmButtonText: '禁用',
        cancelButtonText: '取消',
        inputPlaceholder: '例如：流程已下线 / 被新版本取代',
        inputValidator: (value) => String(value ?? '').length <= 500 || '原因最多 500 字',
      },
    )
    reason = result.value.trim()
  } catch {
    return
  }
  try {
    const slice = ids.slice(0, 200)
    const result = await bulkUpdateMutation.mutateAsync({
      ids: slice,
      enabled: false,
      disabled_reason: reason,
    })
    const failed = result.failed.length
    if (result.updated > 0) ElMessage.success(`已禁用 ${result.updated} 个脚本`)
    if (failed > 0) ElMessage.warning(`${failed} 个脚本操作失败：${result.failed[0]?.message ?? ''}`)
    clearSelection()
  } catch {
    // 全局错误提示
  }
}

function openMoveToProject(ids: string[]): void {
  if (ids.length === 0) return
  moveIds.value = ids
  moveOpen.value = true
}

function batchMove(): void {
  openMoveToProject(selectedIds.value)
}

function batchDisable(): void {
  const ids = selectedIds.value.filter((id) => scripts.value.find((script) => script.id === id)?.enabled !== false)
  void disableScripts(ids, `选中的 ${ids.length} 个脚本`)
}

function batchEnable(): void {
  const ids = selectedIds.value.filter((id) => scripts.value.find((script) => script.id === id)?.enabled === false)
  void setScriptsEnabled(ids, true)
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
  if (command === 'disable') {
    await disableScripts([script.id], script.name || script.id)
    return
  }
  if (command === 'enable') {
    await setScriptsEnabled([script.id], true)
    return
  }
  if (command === 'move') {
    openMoveToProject([script.id])
    return
  }
  if (command === 'delete') {
    try {
      await ElMessageBox.confirm(
        `删除「${script.name || script.id}」后将移入回收站，可在 30 天内恢复；30 天后永久删除（不会删除历史运行记录）。`,
        '删除脚本（移入回收站）',
        { type: 'warning', confirmButtonText: '移入回收站', cancelButtonText: '取消' },
      )
    } catch {
      return
    }
    try {
      await deleteMutation.mutateAsync(script.id)
      ElMessage.success(`已移入回收站「${script.name || script.id}」，30 天内可恢复`)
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
      `删除选中的 ${ids.length} 个脚本？将移入回收站，可在 30 天内恢复，30 天后永久删除；单条失败不会阻塞其他条。`,
      '批量删除脚本（移入回收站）',
      { type: 'warning', confirmButtonText: '移入回收站', cancelButtonText: '取消' },
    )
  } catch {
    return
  }
  try {
    const result = await bulkDeleteMutation.mutateAsync(ids)
    notifyBulkDeleteResult(result, '脚本')
    if (result.deleted > 0) ElMessage.info('已移入回收站，可在 30 天内恢复')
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
/** 运行记录的状态筛选：与「脚本」标签页一样放在卡外的过滤行（卡片内不再有工具栏）。 */
const runStatus = ref('')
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
/** 新建脚本的归属：'' = 未归类；默认沿用当前项目筛选，否则用上次选择。 */
const manualProject = ref('')
const physicalOpen = ref(false)
const importInput = ref<HTMLInputElement | null>(null)

function defaultProjectForNew(): string {
  const current = effectiveProjectFilter.value
  if (current !== 'all' && projectById.value.has(current)) return current
  const last = readLastProject()
  return last && projectById.value.has(last) ? last : ''
}

function openManual(): void {
  manualName.value = ''
  manualNotes.value = ''
  manualProject.value = defaultProjectForNew()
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
  } else if (command === 'import') {
    triggerImport()
  }
}

async function createManual(): Promise<void> {
  const name = manualName.value.trim()
  if (!name) {
    ElMessage.warning('请输入脚本名称')
    return
  }
  const projectId = manualProject.value || null
  try {
    const script = await createMutation.mutateAsync({
      name,
      notes: manualNotes.value.trim(),
      project_id: projectId,
    })
    writeLastProject(projectId)
    ElMessage.success(`脚本已创建${projectId ? `，归入「${projectLabel(projectId)}」` : ''}`)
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
    <header class="pagehead">
      <div class="pagehead-main">
        <div class="eyebrow">{{ activeTab === 'library' ? 'Scripts' : 'Runs' }}</div>
        <h1>{{ activeTab === 'library' ? '脚本' : '运行记录' }}</h1>
        <p class="pagehead-meta">{{ headerMeta }}</p>
      </div>
      <div v-if="activeTab === 'library'" class="pagehead-actions">
        <el-tooltip content="回收站" placement="bottom">
          <button
            class="icon-btn bordered trash-entry"
            type="button"
            aria-label="打开回收站"
            @click="trashOpen = true"
          >
            <SignalIcon name="trash" :size="15" />
            <span v-if="trashCount > 0" class="trash-badge">{{ trashCount > 99 ? '99+' : trashCount }}</span>
          </button>
        </el-tooltip>
        <el-dropdown split-button type="primary" trigger="click" @click="openManual" @command="handleCreateCommand">
          <span class="btn-with-icon"><SignalIcon name="plus" :size="14" />新建脚本</span>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="mirror">从镜像录制</el-dropdown-item>
              <el-dropdown-item command="physical">从真机录制</el-dropdown-item>
              <el-dropdown-item command="import" divided>导入 JSON 文件</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
    </header>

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
            placeholder="搜索脚本名称 / 备注"
            clearable
            @update:model-value="onSearchInput"
          >
            <template #prefix><SignalIcon name="search" :size="13" /></template>
          </el-input>
        </div>
        <el-tooltip content="刷新脚本列表" placement="bottom">
          <button
            class="icon-btn bordered"
            :class="{ 'is-spinning': scriptsQuery.isFetching.value }"
            type="button"
            aria-label="刷新脚本列表"
            @click="refreshScripts"
          >
            <SignalIcon name="refresh" :size="15" />
          </button>
        </el-tooltip>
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
          <button
            class="icon-btn bordered"
            type="button"
            aria-label="刷新运行记录"
            @click="refreshRuns"
          >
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
        <div class="filter-chips" role="group" aria-label="按运行结果筛选">
          <button
            v-for="option in SCRIPT_RUN_RESULT_FILTERS"
            :key="option.value"
            type="button"
            :class="['filter-chip', { active: resultFilter === option.value }]"
            :aria-pressed="resultFilter === option.value"
            @click="setResultFilter(option.value)"
          >
            {{ option.label }}
            <span class="filter-chip-count">{{ resultCounts[option.value] }}</span>
          </button>
        </div>
        <span class="spacer" />
        <el-select
          v-model="projectFilter"
          class="scripts-project"
          size="small"
          aria-label="按项目筛选"
          title="按项目筛选"
        >
          <el-option value="all" :label="`项目：全部（${projectTotalCount}）`" />
          <el-option
            :value="UNASSIGNED_PROJECT"
            :label="`${UNASSIGNED_LABEL}（${projectCounts.get(null) ?? 0}）`"
          />
          <el-option
            v-for="project in projects"
            :key="project.id"
            :value="project.id"
            :label="`${project.name}（${projectCounts.get(project.id) ?? 0}）`"
          >
            <span class="project-option">
              <SignalIcon name="folder" :size="11" />
              <span class="project-option-name">{{ project.name }}</span>
              <span class="filter-option-count">{{ projectCounts.get(project.id) ?? 0 }}</span>
            </span>
          </el-option>
          <el-option :value="MANAGE_PROJECT_OPTION" label="管理项目…" />
        </el-select>
        <el-select
          v-model="sort"
          class="scripts-sort"
          size="small"
          aria-label="脚本排序"
          title="排序"
        >
          <el-option
            v-for="option in SCRIPT_SORT_OPTIONS"
            :key="option.value"
            :value="option.value"
            :label="option.label"
          />
        </el-select>
        <el-popover placement="bottom-end" :width="224" trigger="click">
          <template #reference>
            <button
              class="icon-btn bordered filter-entry"
              :class="{ on: extraFilterCount > 0 }"
              type="button"
              title="更多筛选（来源 / 已禁用）"
              aria-label="更多筛选"
            >
              <SignalIcon name="filter" :size="15" />
              <span v-if="extraFilterCount > 0" class="filter-entry-badge">{{ extraFilterCount }}</span>
            </button>
          </template>
          <div class="filter-popover">
            <div class="filter-popover-title">来源</div>
            <button
              v-for="option in SCRIPT_SOURCE_FILTERS"
              :key="option.value"
              type="button"
              :class="['filter-option', { active: sourceFilter === option.value }]"
              @click="setSourceFilter(option.value)"
            >
              <span>{{ option.label }}</span>
              <span class="filter-option-count">{{ sourceCounts[option.value] }}</span>
            </button>
            <div class="filter-popover-divider" aria-hidden="true" />
            <button
              type="button"
              :class="['filter-option', { active: enabledFilter === 'false' }]"
              :aria-pressed="enabledFilter === 'false'"
              @click="toggleDisabledFilter"
            >
              <span>只看已禁用</span>
              <span class="filter-option-count">{{ disabledCount }}</span>
            </button>
            <div class="filter-popover-divider" aria-hidden="true" />
            <button type="button" class="filter-option filter-option-reset" @click="clearFilters">
              <SignalIcon name="refresh" :size="12" />清除全部筛选
            </button>
          </div>
        </el-popover>
      </div>

      <Notice v-if="scriptsQuery.isError.value" severity="danger" title="脚本列表加载失败">
        <div class="row wrap">
          <span>{{ describeApiError(scriptsQuery.error.value) }}</span>
          <el-button size="small" @click="refreshScripts">重试</el-button>
        </div>
      </Notice>

      <ScriptsTable
        :scripts="scripts"
        :projects="projects"
        :loading="scriptsQuery.isLoading.value"
        :selected-ids="selectedIds"
        :average-durations="averageDurations"
        :total="filteredTotal"
        :page="page"
        :page-size="PAGE_SIZE"
        :search-active="Boolean(search)"
        :filter-active="hasActiveFilter"
        :batch-busy="batchBusy"
        :delete-pending="bulkDeleteMutation.isPending.value"
        :metadata-pending="bulkUpdateMutation.isPending.value"
        :trash-count="trashCount"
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
        @batch-move="batchMove"
        @batch-disable="batchDisable"
        @batch-enable="batchEnable"
        @clear-selection="clearSelection"
        @create="openManual"
        @import="triggerImport"
        @clear-filters="clearFilters"
        @open-trash="trashOpen = true"
      />

      <div v-if="subScriptHint" class="sub-script-hint">
        <SignalIcon name="alert" :size="13" />
        <span>{{ subScriptHint }}</span>
      </div>
    </template>

    <template v-else>
      <div class="scripts-filters">
        <span class="hint">运行记录保留脚本快照，脚本修改后仍可回看。</span>
        <span class="spacer" />
        <el-select
          v-model="runStatus"
          class="scripts-project"
          size="small"
          clearable
          placeholder="状态：全部"
          aria-label="按运行状态筛选"
        >
          <el-option
            v-for="option in RUN_STATUS_OPTIONS"
            :key="option.value"
            :value="option.value"
            :label="option.label"
          />
        </el-select>
      </div>
      <RunHistoryPanel ref="runHistoryRef" :search="runsSearch" :status="runStatus" />
    </template>

    <TrashDrawer
      :open="trashOpen"
      :projects="projects"
      @update:open="trashOpen = $event"
      @restored="refreshScripts"
      @purged="refreshScripts"
    />

    <MoveToProjectDialog
      v-model:open="moveOpen"
      :ids="moveIds"
      :projects="projects"
      @done="refreshScripts"
    />

    <ProjectManagerDialog
      v-model:open="projectManagerOpen"
      :projects="projects"
      :counts="projectCounts"
    />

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
        <el-form-item label="归属项目">
          <el-select v-model="manualProject" style="width: 100%" aria-label="归属项目">
            <el-option value="" :label="UNASSIGNED_LABEL" />
            <el-option
              v-for="project in projects"
              :key="project.id"
              :value="project.id"
              :label="project.name"
            >
              <span class="project-option">
                <SignalIcon name="folder" :size="11" />
                <span class="project-option-name">{{ project.name }}</span>
              </span>
            </el-option>
          </el-select>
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
.pagehead {
  /* 运行记录 tab 没有右上角动作组；给页头一个固定最小高度，
     保证两个 tab 的表格起点完全一致（切换时不上下跳）。 */
  min-height: 30px;
  margin-bottom: 0;
}

/* mockup：eyebrow 保留在 DOM 里但视觉隐藏，标题与 meta 同一行。 */
.pagehead .eyebrow {
  display: none;
}

.pagehead-main {
  display: flex;
  align-items: baseline;
  gap: 12px;
  flex-wrap: wrap;
}

.pagehead-meta {
  margin: 0;
  font-size: 11.5px;
}

.scripts-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.scripts-search {
  width: min(250px, 42vw);
}

.btn-with-icon {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.icon-btn.bordered {
  border-color: var(--line);
}

.icon-btn.is-spinning .signal-ic {
  animation: spin 1s linear infinite;
}

.scripts-filters {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  /* 脚本页是 chips（26px）、运行记录是下拉（24px）：统一到 28px，表格起点不随 tab 变化。 */
  min-height: 28px;
}

.filter-chips {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.filter-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: 999px;
  background: transparent;
  color: var(--muted);
  font-family: inherit;
  font-size: 11.5px;
  cursor: pointer;
}

.filter-chip:hover {
  color: var(--ink-2);
  background: var(--panel-2);
}

.filter-chip.active {
  border-color: var(--line);
  background: var(--panel-3);
  color: var(--ink);
}

.filter-chip-count {
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 10px;
}

.scripts-sort {
  width: 112px;
  flex: none;
}

.scripts-project {
  width: 168px;
  flex: none;
}

.project-option {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.project-option-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 「筛选」入口：角标表示弹层里有几个维度生效 */
.filter-entry {
  position: relative;
}

.filter-entry-badge {
  position: absolute;
  top: -4px;
  right: -4px;
  min-width: 13px;
  height: 13px;
  padding: 0 3px;
  border-radius: 7px;
  background: var(--accent-fill);
  color: var(--el-color-white, #fff);
  font-family: var(--mono);
  font-size: 8.5px;
  font-weight: 600;
  line-height: 13px;
  text-align: center;
}

.filter-popover-divider {
  height: 1px;
  margin: 4px -2px;
  background: var(--line);
}

.filter-option-reset {
  justify-content: flex-start;
  gap: 6px;
  color: var(--muted);
}

.filter-option-reset:hover {
  color: var(--accent);
}

.filter-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  height: 28px;
  padding: 0 8px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--muted);
  font-family: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.filter-option-count {
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}

.trash-entry {
  position: relative;
}

.trash-badge {
  position: absolute;
  top: -4px;
  right: -4px;
  min-width: 14px;
  height: 14px;
  padding: 0 4px;
  border-radius: 7px;
  background: var(--accent-fill);
  color: var(--el-color-white, #fff);
  font-family: var(--mono);
  font-size: 9px;
  font-weight: 600;
  line-height: 14px;
  text-align: center;
}

.filter-popover {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.filter-popover-title {
  margin-bottom: 4px;
  color: var(--muted-2);
  font-size: 10.5px;
  font-weight: 600;
}

.filter-option:hover {
  background: var(--surface-2);
  color: var(--ink);
}

.filter-option.active {
  background: var(--accent-soft);
  color: var(--accent);
}

.sub-script-hint {
  display: flex;
  align-items: center;
  gap: 9px;
  margin-top: 2px;
  color: var(--muted-2);
  font-size: 11px;
}

.sub-script-hint .signal-ic {
  flex: none;
  color: var(--amber);
}
</style>