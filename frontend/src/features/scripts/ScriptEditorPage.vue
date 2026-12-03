<script setup lang="ts">
import { Close, EditPen } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useWindowSize } from '@vueuse/core'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'

import { describeApiError, validationErrorsOf } from '@/api/client'
import { useScript, useUpdateScript, useValidateScriptData } from '@/api/scripts'
import { useRootVariables } from '@/api/variables'
import { provideScriptVariables } from '@/composables/useScriptVariables'
import {
  collectUsedVariables,
  declaredVariables,
  missingVariables,
  validVariableName,
} from '@/lib/scriptVars'
import type { NodeType, Script, ScriptData, ScriptValidation, StepNode } from '@/types/api'
import {
  formatRelative,
  prettyJson,
  runStatusMeta,
  safeParseJson,
  sourceMeta,
} from '@/lib/format'
import { useRunQueueStore } from '@/stores/runQueue'
import PageHead from '@/components/PageHead.vue'
import Notice from '@/components/Notice.vue'
import SignalIcon from '@/components/SignalIcon.vue'
import StatusTag from '@/components/StatusTag.vue'

import JsonSourcePanel from './JsonSourcePanel.vue'
import NodeForm from './NodeForm.vue'
import NodeList from './NodeList.vue'
import ScriptInfoRail from './ScriptInfoRail.vue'
import ScriptSettingsForm from './ScriptSettingsForm.vue'
import {
  applyNewNodeDefaults,
  cloneScriptData,
  createStep,
  defaultParams,
  nextNodeName,
  normalizeDraft,
  normalizeScriptData,
} from './nodeDefaults'
import './scripts.css'

const route = useRoute()
const router = useRouter()
const id = computed(() => String(route.params.id ?? ''))

const scriptQuery = useScript(id)
const updateMutation = useUpdateScript(id)
const validateMutation = useValidateScriptData()

const draft = ref<ScriptData | null>(null)
const selectedId = ref<string | null>(null)
const dirty = ref(false)
const jsonText = ref('')
const jsonDirty = ref(false)
const jsonError = ref<string | null>(null)
const validation = ref<ScriptValidation | null>(null)
const settingsDrawerOpen = ref(false)
const jsonOpen = ref(false)
const validationOpen = ref(false)
const loadedId = ref<string | null>(null)
const nodeListRef = ref<{ clearSearch: () => void } | null>(null)
const nodeScrollRef = ref<HTMLElement | null>(null)
const editingName = ref(false)
const nameDraft = ref('')
const nameBeforeEdit = ref('')
const nameInputRef = ref<{ focus: () => void } | null>(null)

const { width: windowWidth } = useWindowSize()
const jsonDrawerSize = computed(() => (windowWidth.value <= 900 ? '100%' : '560px'))
const settingsDrawerSize = computed(() => (windowWidth.value <= 900 ? '100%' : '520px'))
const infoDrawerSize = computed(() => (windowWidth.value <= 720 ? '100%' : '340px'))
/** ≤1080 三栏会挤，右侧信息栏收进「信息」抽屉（不新增路由）。 */
const wideLayout = computed(() => windowWidth.value > 1080)
const infoDrawerOpen = ref(false)
const runQueue = useRunQueueStore()

watch(wideLayout, (wide) => {
  if (wide) infoDrawerOpen.value = false
})

const hasUnsavedChanges = computed(() => dirty.value || jsonDirty.value)
const script = computed<Script | null>(() => scriptQuery.data.value ?? null)
const source = computed(() => sourceMeta(script.value?.source))

function loadFromScript(nextScript: Script): void {
  if (loadedId.value === nextScript.id) return
  loadedId.value = nextScript.id
  const data = cloneScriptData(normalizeScriptData(nextScript))
  draft.value = data
  const routeNode = String(route.query.node ?? '')
  selectedId.value =
    routeNode && data.steps.some((step) => step.id === routeNode)
      ? routeNode
      : (data.steps[0]?.id ?? null)
  jsonText.value = prettyJson(data)
  jsonDirty.value = false
  jsonError.value = null
  dirty.value = false
  validation.value = null
  validationOpen.value = false
  settingsDrawerOpen.value = false
  jsonOpen.value = false
  editingName.value = false
}

watch(
  () => scriptQuery.data.value,
  (nextScript) => {
    if (nextScript) loadFromScript(nextScript)
  },
  { immediate: true },
)

watch(selectedId, async () => {
  await nextTick()
  nodeScrollRef.value?.scrollTo({ top: 0 })
})

watch(
  () => route.query.node,
  (value) => {
    const nodeId = String(value ?? '')
    if (nodeId && draft.value?.steps.some((step) => step.id === nodeId)) {
      selectedId.value = nodeId
    }
  },
)

const selectedIndex = computed(() => {
  if (!draft.value || !selectedId.value) return -1
  return draft.value.steps.findIndex((step) => step.id === selectedId.value)
})

const selectedNode = computed(() => {
  const data = draft.value
  return data && selectedIndex.value >= 0 ? data.steps[selectedIndex.value] : null
})

const stepCount = computed(() => draft.value?.steps.length ?? 0)
const variableCount = computed(() => Object.keys(draft.value?.variables ?? {}).length)

const stepIssues = computed<Record<string, { errors: number; warnings: number }>>(() => {
  const result: Record<string, { errors: number; warnings: number }> = {}
  const data = draft.value
  if (!data || !validation.value) return result
  const add = (path: string, key: 'errors' | 'warnings'): void => {
    const match = path.match(/^(?:script\.)?steps(?:\[|\.)(\d+)/)
    if (!match) return
    const node = data.steps[Number(match[1])]
    if (!node) return
    const issue = (result[node.id] ??= { errors: 0, warnings: 0 })
    issue[key] += 1
  }
  validation.value.errors.forEach((item) => add(item.path, 'errors'))
  validation.value.warnings.forEach((item) => add(item.path, 'warnings'))
  return result
})

function startEditName(): void {
  if (!draft.value) return
  nameBeforeEdit.value = draft.value.name
  nameDraft.value = draft.value.name
  editingName.value = true
  void nextTick(() => nameInputRef.value?.focus())
}

function commitName(): void {
  if (!editingName.value || !draft.value) return
  const name = nameDraft.value.trim()
  if (!name) {
    ElMessage.warning('脚本名称不能为空')
    nameDraft.value = draft.value.name
    editingName.value = false
    return
  }
  editingName.value = false
  if (name !== nameBeforeEdit.value) {
    applyDraft({ ...draft.value, name })
  }
}

function cancelName(): void {
  editingName.value = false
  nameDraft.value = nameBeforeEdit.value
}

function openRun(runId: number): void {
  void router.push(`/runs/${runId}`)
}

function openLastRun(): void {
  const run = script.value?.last_run
  if (run) openRun(run.id)
}

function openOriginRecording(): void {
  const recordingId = script.value?.origin_recording_id
  if (recordingId) void router.push(`/recorder/${recordingId}`)
}

function applyDraft(next: ScriptData): void {
  draft.value = next
  dirty.value = true
  validation.value = null
  validationOpen.value = false
  if (!jsonDirty.value) {
    jsonText.value = prettyJson(next)
    jsonError.value = null
  }
}

function patchNode(next: StepNode): void {
  const data = draft.value
  if (!data) return
  applyDraft({ ...data, steps: data.steps.map((step) => (step.id === next.id ? next : step)) })
}

// 变量上下文：节点表单里的「{{ }}」按钮、未声明变量提示都从这里取（随草稿实时变化）。
// 只扫描 steps：脚本变量默认值里的 {{root.xxx}} 是根变量引用，不是“节点用了未声明变量”。
const rootVariablesQuery = useRootVariables()
const rootVariables = computed<Record<string, string>>(
  () => rootVariablesQuery.data.value?.variables ?? {},
)
const scriptVariables = computed<Record<string, string>>(() => declaredVariables(draft.value?.variables))
const usedVariables = computed<string[]>(() => collectUsedVariables(draft.value?.steps ?? []))
const missingScriptVariables = computed<string[]>(() =>
  missingVariables(scriptVariables.value, usedVariables.value),
)

provideScriptVariables({
  variables: scriptVariables,
  used: usedVariables,
  missing: missingScriptVariables,
  label: '脚本变量',
  addVariable(name: string): void {
    const data = draft.value
    if (!data) return
    const key = name.trim()
    if (!validVariableName(key) || key in data.variables) return
    applyDraft({ ...data, variables: { ...data.variables, [key]: '' } })
  },
  openSettings(): void {
    settingsDrawerOpen.value = true
  },
})

function insertStep(step: StepNode): void {
  const data = draft.value
  if (!data) return
  const steps = [...data.steps]
  const insertAt = selectedIndex.value >= 0 ? selectedIndex.value + 1 : steps.length
  steps.splice(insertAt, 0, step)
  applyDraft({ ...data, steps })
  nodeListRef.value?.clearSearch()
  selectedId.value = step.id
}

function addNode(type: NodeType): void {
  const data = draft.value
  if (!data) return
  const step = applyNewNodeDefaults(
    createStep(
      type,
      data.steps.map((item) => item.id),
    ),
    data.settings,
  )
  step.name = nextNodeName(type, data.steps)
  insertStep(step)
}

/** 快捷入口：复用 app step 的 clear 动作，不新增 step type/schema。 */
function addClearDataNode(): void {
  const data = draft.value
  if (!data) return
  const step = createStep(
    'app',
    data.steps.map((item) => item.id),
  )
  step.rerun_safety = 'destructive'
  step.params = { ...defaultParams('app'), action: 'clear' }
  const usedNames = new Set(data.steps.map((item) => item.name))
  let index = 1
  while (usedNames.has(`清除数据${index}`)) index += 1
  step.name = `清除数据${index}`
  insertStep(step)
}

function moveNode(nodeId: string, direction: -1 | 1): void {
  const data = draft.value
  if (!data) return
  const index = data.steps.findIndex((step) => step.id === nodeId)
  const targetIndex = index + direction
  if (index < 0 || targetIndex < 0 || targetIndex >= data.steps.length) return
  const steps = [...data.steps]
  const temp = steps[index]
  steps[index] = steps[targetIndex]
  steps[targetIndex] = temp
  applyDraft({ ...data, steps })
}

/** 拖拽排序：只改本地 steps 并标 dirty，保存仍走顶部按钮；step.id 保持稳定。 */
function reorderNode(fromId: string, targetId: string, position: 'before' | 'after'): void {
  const data = draft.value
  if (!data || fromId === targetId) return
  const fromIndex = data.steps.findIndex((step) => step.id === fromId)
  const targetIndex = data.steps.findIndex((step) => step.id === targetId)
  if (fromIndex < 0 || targetIndex < 0) return
  const steps = [...data.steps]
  const moved = steps.splice(fromIndex, 1)[0]
  let insertAt = targetIndex + (position === 'after' ? 1 : 0)
  if (fromIndex < insertAt) insertAt -= 1
  steps.splice(insertAt, 0, moved)
  if (steps.every((step, index) => step.id === data.steps[index]?.id)) return
  applyDraft({ ...data, steps })
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (target.isContentEditable) return true
  return Boolean(target.closest('[contenteditable="true"]'))
}

/** ⌘/Ctrl+S 保存；Alt+↑/↓ 移动当前节点（输入框内不拦截 Alt 移动）。 */
function handleGlobalKeydown(event: KeyboardEvent): void {
  if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 's') {
    event.preventDefault()
    if (editingName.value) commitName()
    if (hasUnsavedChanges.value && !updateMutation.isPending.value) void handleSave()
    return
  }
  if (!event.altKey || event.ctrlKey || event.metaKey) return
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
  if (isEditableTarget(event.target)) return
  const nodeId = selectedId.value
  if (!nodeId || !draft.value) return
  event.preventDefault()
  moveNode(nodeId, event.key === 'ArrowUp' ? -1 : 1)
}

function handleBeforeUnload(event: BeforeUnloadEvent): void {
  if (!hasUnsavedChanges.value) return
  event.preventDefault()
  event.returnValue = ''
}

onMounted(() => {
  window.addEventListener('keydown', handleGlobalKeydown)
  window.addEventListener('beforeunload', handleBeforeUnload)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleGlobalKeydown)
  window.removeEventListener('beforeunload', handleBeforeUnload)
})

onBeforeRouteLeave(async () => {
  if (!hasUnsavedChanges.value) return true
  try {
    await ElMessageBox.confirm('当前脚本有未保存的修改，离开后修改将丢失。', '未保存的修改', {
      type: 'warning',
      confirmButtonText: '离开',
      cancelButtonText: '留在此页',
    })
    return true
  } catch {
    return false
  }
})

/** v0.3 运行入口统一到控制台队列：先把当前脚本放进队列，再切到自动控制。 */
function handleRun(): void {
  if (editingName.value) commitName()
  if (hasUnsavedChanges.value) {
    ElMessage.warning('脚本有未保存修改，请先保存后再运行')
    return
  }
  const data = draft.value
  const current = script.value
  if (!data || !current) return
  if (runQueue.isActive) {
    ElMessage.warning('运行队列正在执行，先停止或等待结束再运行')
    void router.push({ path: '/console', query: { tab: 'auto' } })
    return
  }
  const added = runQueue.add([
    {
      scriptId: current.id,
      scriptName: data.name || current.name,
      stepCount: data.steps.length,
      variableCount: Object.keys(data.variables ?? {}).length,
    },
  ])
  runQueue.selectScript(current.id)
  if (added.length === 0) ElMessage.info('该脚本已在运行队列中，已切到控制台')
  void router.push({ path: '/console', query: { tab: 'auto' } })
}

function deleteNode(nodeId: string): void {
  const data = draft.value
  if (!data || data.steps.length <= 1) return
  const index = data.steps.findIndex((step) => step.id === nodeId)
  const steps = data.steps.filter((step) => step.id !== nodeId)
  applyDraft({ ...data, steps })
  if (selectedId.value === nodeId) {
    selectedId.value = steps[Math.min(Math.max(index, 0), steps.length - 1)]?.id ?? null
  }
}

function deleteSelected(): void {
  if (selectedNode.value) deleteNode(selectedNode.value.id)
}

function parseJsonToData(text: string): { data?: ScriptData; error?: string } {
  const parsed = safeParseJson<unknown>(text)
  if (!parsed.ok) return { error: parsed.error }
  const value = parsed.value
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: '顶层必须是 JSON 对象' }
  const record = value as Partial<ScriptData>
  if (!Array.isArray(record.steps)) return { error: '缺少 steps 数组' }
  if (typeof record.name !== 'string' || !record.name.trim()) return { error: '缺少 name 字段（脚本名称）' }
  return { data: normalizeDraft(record) }
}

function handleJsonChange(text: string): void {
  jsonText.value = text
  jsonDirty.value = true
  const parsed = parseJsonToData(text)
  jsonError.value = parsed.error ?? null
}

function handleFormat(): void {
  const parsed = parseJsonToData(jsonText.value)
  if (parsed.error || !parsed.data) {
    jsonError.value = parsed.error ?? 'JSON 无效'
    return
  }
  jsonText.value = prettyJson(parsed.data)
  jsonError.value = null
}

function handleApplyJson(): void {
  const parsed = parseJsonToData(jsonText.value)
  if (parsed.error || !parsed.data) {
    jsonError.value = parsed.error ?? 'JSON 无效'
    ElMessage.error(`JSON 无效：${parsed.error ?? '未知错误'}`)
    return
  }
  draft.value = parsed.data
  dirty.value = true
  jsonDirty.value = false
  jsonText.value = prettyJson(parsed.data)
  jsonError.value = null
  validation.value = null
  validationOpen.value = false
  if (!parsed.data.steps.some((step) => step.id === selectedId.value)) {
    selectedId.value = parsed.data.steps[0]?.id ?? null
  }
  ElMessage.success('已应用到表单')
}

function handleResetJson(): void {
  if (!draft.value) return
  jsonText.value = prettyJson(draft.value)
  jsonDirty.value = false
  jsonError.value = null
  validation.value = null
  validationOpen.value = false
  ElMessage.success('已恢复为表单内容')
}

/** 保存/校验前取有效数据：JSON 有改动且能解析时以源码为准。 */
function effectiveData(): ScriptData | null {
  const data = draft.value
  if (!data) return null
  if (!jsonDirty.value) return data
  const parsed = parseJsonToData(jsonText.value)
  if (parsed.error || !parsed.data) {
    const errorText = parsed.error ?? 'JSON 无效'
    jsonError.value = errorText
    jsonOpen.value = true
    ElMessage.error(`JSON 无效：${errorText}`)
    return null
  }
  draft.value = parsed.data
  dirty.value = true
  jsonDirty.value = false
  jsonText.value = prettyJson(parsed.data)
  jsonError.value = null
  return parsed.data
}

async function handleSave(): Promise<boolean> {
  const data = effectiveData()
  if (!data) return false
  if (data.steps.length === 0) {
    ElMessage.warning('脚本至少需要一个节点')
    return false
  }
  try {
    await updateMutation.mutateAsync({ name: data.name, notes: data.notes, data })
    dirty.value = false
    jsonDirty.value = false
    validation.value = null
    validationOpen.value = false
    loadedId.value = id.value
    // 保存接口已拦截 error；这里补一次自动检查，把 warning（如子脚本不存在）展示出来。
    try {
      const checked = await validateMutation.mutateAsync({ data })
      if (checked.warnings.length > 0) {
        validation.value = checked
        validationOpen.value = true
        ElMessage.warning(`脚本已保存，有 ${checked.warnings.length} 条警告`)
      } else {
        ElMessage.success('脚本已保存')
      }
    } catch {
      ElMessage.success('脚本已保存')
    }
    return true
  } catch (error) {
    const errors = validationErrorsOf(error)
    if (errors.length > 0) {
      validation.value = { valid: false, errors, warnings: [] }
      validationOpen.value = true
      // 节点内错误：关掉设置抽屉，让用户直接看到可点击定位的校验条
      if (settingsDrawerOpen.value && errors.every((item) => item.path.startsWith('steps'))) {
        settingsDrawerOpen.value = false
      }
      ElMessage.error(`保存失败：${errors[0]?.message ?? '校验未通过'}`)
    }
    return false
  }
}

async function handleSaveFromSettings(): Promise<void> {
  if (await handleSave()) settingsDrawerOpen.value = false
}

function jumpToPath(path: string): void {
  const data = draft.value
  if (!data) return
  const match = path.match(/^(?:script\.)?steps(?:\[|\.)(\d+)/)
  if (match) {
    const node = data.steps[Number(match[1])]
    if (node) {
      nodeListRef.value?.clearSearch()
      selectedId.value = node.id
      return
    }
  }
  if (path.startsWith('name') || path.startsWith('notes') || path.startsWith('settings') || path.startsWith('defaults') || path.startsWith('variables')) {
    settingsDrawerOpen.value = true
    ElMessage.info('该问题在「脚本设置」中')
  }
}
</script>

<template>
  <div v-if="scriptQuery.isLoading.value" class="page">
    <el-skeleton :rows="10" animated />
  </div>

  <div v-else-if="scriptQuery.isError.value" class="page">
    <el-result icon="warning" title="脚本加载失败" :sub-title="describeApiError(scriptQuery.error.value)">
      <template #extra>
        <el-button @click="scriptQuery.refetch()">重试</el-button>
        <el-button type="primary" @click="router.push('/scripts')">返回脚本列表</el-button>
      </template>
    </el-result>
  </div>

  <div v-else-if="!draft" class="page">
    <el-skeleton :rows="10" animated />
  </div>

  <div v-else class="page-fill script-editor-page">
    <PageHead :title="draft.name || '脚本编辑器'" @back="router.push('/scripts')">
      <template #back><SignalIcon name="arrow-left" :size="15" /></template>
      <template #title>
        <div class="script-title">
          <el-input
            v-if="editingName"
            ref="nameInputRef"
            v-model="nameDraft"
            class="script-name-input"
            size="small"
            maxlength="200"
            @keydown.enter.prevent="commitName"
            @keydown.esc.prevent="cancelName"
            @blur="commitName"
          />
          <template v-else>
            <h1 :title="draft.name || '脚本编辑器'" @dblclick="startEditName">
              {{ draft.name || '脚本编辑器' }}
            </h1>
            <button type="button" class="icon-btn name-edit" title="重命名脚本" @click="startEditName">
              <el-icon><EditPen /></el-icon>
            </button>
          </template>
        </div>
      </template>
      <template #below-title>
        <div class="script-meta-line">
          <span>{{ stepCount }} 个节点</span>
          <span class="sep">·</span>
          <span>{{ variableCount }} 个变量</span>
          <template v-if="script">
            <span class="sep">·</span>
            <span>v{{ script.schema_version }}</span>
            <span class="sep">·</span>
            <span :title="`最后编辑：${script.updated_at ?? '未知'}`">
              最后编辑 {{ formatRelative(script.updated_at) }}
            </span>
          </template>
        </div>
      </template>
      <template #title-extra>
        <StatusTag v-if="script" :tone="source.tone">{{ source.label }}</StatusTag>
        <StatusTag v-if="hasUnsavedChanges" tone="amber">未保存</StatusTag>
        <button
          v-if="script?.last_run"
          type="button"
          class="last-run-chip"
          :title="`运行 #${script.last_run.id}`"
          @click="openLastRun"
        >
          <StatusTag :tone="runStatusMeta(script.last_run.status).tone">
            {{ runStatusMeta(script.last_run.status).label }}
          </StatusTag>
          <span class="hint">
            {{ formatRelative(script.last_run.started_at ?? script.last_run.created_at) }}
          </span>
        </button>
        <StatusTag v-else tone="gray">未运行</StatusTag>
      </template>
      <template #actions>
        <el-button v-if="!wideLayout" @click="infoDrawerOpen = true">
          <span class="btn-with-icon"><SignalIcon name="layers" :size="14" />信息</span>
        </el-button>
        <el-button @click="settingsDrawerOpen = true">
          <span class="btn-with-icon"><SignalIcon name="settings" :size="14" />设置</span>
        </el-button>
        <el-button @click="jsonOpen = true">
          <span class="btn-with-icon"><SignalIcon name="code" :size="14" />JSON</span>
        </el-button>
        <el-button
          :disabled="stepCount === 0 || updateMutation.isPending.value"
          :title="hasUnsavedChanges ? '请先保存后再运行' : '运行脚本（加入控制台队列）'"
          @click="handleRun"
        >
          <span class="btn-with-icon"><SignalIcon name="play" :size="14" />运行</span>
        </el-button>
        <el-button
          type="primary"
          :loading="updateMutation.isPending.value"
          :disabled="!hasUnsavedChanges"
          title="保存（⌘S / Ctrl+S）"
          @click="handleSave"
        >
          <span class="btn-with-icon"><SignalIcon name="check" :size="14" />保存</span>
        </el-button>
      </template>
    </PageHead>

    <Notice v-if="jsonDirty" severity="warning" title="源码未应用">
      JSON 源码有未应用的修改；保存时会以源码为准。
      <template #actions>
        <el-button size="small" type="primary" plain @click="handleApplyJson">应用到表单</el-button>
        <el-button size="small" @click="handleResetJson">放弃源码改动</el-button>
      </template>
    </Notice>

    <div v-if="validation && validationOpen" class="card editor-validation">
      <div class="editor-validation-head">
        <StatusTag :tone="!validation.valid ? 'red' : validation.warnings.length ? 'amber' : 'green'">
          {{ !validation.valid ? '未通过' : validation.warnings.length ? '有警告' : '通过' }}
        </StatusTag>
        <strong>脚本校验</strong>
        <span class="hint">错误 {{ validation.errors.length }} · 警告 {{ validation.warnings.length }}</span>
        <span class="spacer" />
        <el-button text :icon="Close" title="关闭校验结果" @click="validationOpen = false" />
      </div>
      <div class="editor-validation-body">
        <div
          v-for="(item, index) in validation.errors"
          :key="`error-${index}-${item.path}`"
          class="validation-item"
          :title="item.path ? `点击定位：${item.path}` : undefined"
          @click="jumpToPath(item.path)"
        >
          <StatusTag tone="red">错误</StatusTag>
          <span class="code-text">{{ item.path || 'script' }}</span>
          <span>{{ item.message }}</span>
        </div>
        <div
          v-for="(item, index) in validation.warnings"
          :key="`warning-${index}-${item.path}`"
          class="validation-item"
          :title="item.path ? `点击定位：${item.path}` : undefined"
          @click="jumpToPath(item.path)"
        >
          <StatusTag tone="amber">警告</StatusTag>
          <span class="code-text">{{ item.path || 'script' }}</span>
          <span>{{ item.message }}</span>
        </div>
        <div v-if="validation.errors.length === 0 && validation.warnings.length === 0" class="hint">
          没有发现错误
        </div>
      </div>
    </div>

    <div class="editor-grid">
      <NodeList
        ref="nodeListRef"
        :steps="draft.steps"
        :selected-id="selectedId"
        :issues="stepIssues"
        @select="selectedId = $event"
        @add="addNode"
        @add-preset="addClearDataNode"
        @reorder="reorderNode"
        @delete="deleteNode"
      />

      <div class="editor-main">
        <div class="card editor-card node-card">
          <div ref="nodeScrollRef" class="card-body">
            <NodeForm
              v-if="selectedNode"
              :node="selectedNode"
              :total="stepCount"
              :steps="draft.steps"
              :default-on-fail="draft.settings.on_fail"
              :default-retry="draft.settings.retry"
              :script-screenshot-on-fail="draft.settings.screenshot_on_fail"
              :default-timeout-ms="draft.settings.default_timeout_ms"
              :default-delay-before-ms="draft.settings.default_delay_before_ms"
              :default-delay-after-ms="draft.settings.default_delay_after_ms"
              @change="patchNode"
              @delete="deleteSelected"
            />
            <el-empty v-else description="选择左侧节点进行编辑" :image-size="64">
              <el-button size="small" type="primary" plain @click="addNode('click')">
                <span class="btn-with-icon"><SignalIcon name="plus" :size="13" />新增点击节点</span>
              </el-button>
            </el-empty>
          </div>
        </div>
      </div>

      <ScriptInfoRail
        v-if="script && wideLayout"
        class="editor-rail"
        :script="script"
        :draft="draft"
        @open-settings="settingsDrawerOpen = true"
        @open-run="openRun"
        @open-origin="openOriginRecording"
      />
    </div>

    <el-drawer v-model="settingsDrawerOpen" title="脚本设置" :size="settingsDrawerSize" append-to-body class="settings-drawer">
      <ScriptSettingsForm :data="draft" :root-variables="rootVariables" @change="applyDraft" />
      <template #footer>
        <el-button @click="settingsDrawerOpen = false">关闭</el-button>
        <el-button
          type="primary"
          :loading="updateMutation.isPending.value"
          :disabled="!hasUnsavedChanges"
          @click="handleSaveFromSettings"
        >
          保存脚本
        </el-button>
      </template>
    </el-drawer>

    <el-drawer v-model="infoDrawerOpen" title="脚本信息" :size="infoDrawerSize" append-to-body class="info-drawer">
      <ScriptInfoRail
        v-if="script"
        :script="script"
        :draft="draft"
        @open-settings="settingsDrawerOpen = true"
        @open-run="openRun"
        @open-origin="openOriginRecording"
      />
    </el-drawer>

    <el-drawer v-model="jsonOpen" title="JSON 源码" :size="jsonDrawerSize" append-to-body class="json-drawer">
      <div class="json-drawer-content">
        <JsonSourcePanel
          :text="jsonText"
          :dirty="jsonDirty"
          :parse-error="jsonError"
          :validation="validation"
          @update:text="handleJsonChange"
          @format="handleFormat"
          @apply="handleApplyJson"
          @reset="handleResetJson"
          @jump-path="jumpToPath"
        />
      </div>
    </el-drawer>
  </div>
</template>

<style scoped>
/* 三栏：步骤列表 / 节点表单 / 信息栏；≤1240 右栏收窄，≤1080 右栏收进「信息」抽屉。 */
.script-editor-page .editor-grid {
  grid-template-columns: 300px minmax(0, 1fr) 286px;
}

.editor-rail {
  align-self: stretch;
  min-height: 0;
}

.script-meta-line {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
}

.script-meta-line .sep {
  color: var(--line-2);
}

.btn-with-icon {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

@media (max-width: 1360px) {
  .script-editor-page .editor-grid {
    grid-template-columns: 286px minmax(0, 1fr) 272px;
  }
}

@media (max-width: 1240px) {
  .script-editor-page .editor-grid {
    grid-template-columns: 272px minmax(0, 1fr) 248px;
  }
}

@media (max-width: 1080px) {
  .script-editor-page .editor-grid {
    grid-template-columns: 272px minmax(0, 1fr);
  }
}

@media (max-width: 900px) {
  .script-editor-page .editor-grid {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: 220px minmax(0, 1fr);
  }
}
</style>
