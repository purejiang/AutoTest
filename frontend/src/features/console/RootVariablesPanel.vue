<script setup lang="ts">
// 控制台「根变量」表单：变量树最顶层，保存在后端 ~/.autotest/variables.json。
// 只允许脚本变量默认值/运行参数值用 {{name}} 引用；节点里不能直接用根变量。
import { Delete, Plus } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import { computed, onMounted, ref, watch } from 'vue'

import { useRootVariables, useUpdateRootVariables } from '@/api/variables'
import { describeApiError } from '@/api/client'
import {
  findUnresolvedReferences,
  findVariableCycle,
  validVariableName,
} from '@/lib/scriptVars'
import Notice from '@/components/Notice.vue'
import VariableField from '@/components/VariableField.vue'

interface RootRow {
  id: number
  name: string
  value: string
}

const LEGACY_GLOBAL_VARS_KEY = 'autotest.globalVars.v1'

const query = useRootVariables()
const updateMutation = useUpdateRootVariables()

const rows = ref<RootRow[]>([])
const savedSignature = ref('')
const initialized = ref(false)
const legacyText = ref('')
let uid = 0

const signature = computed(() =>
  rows.value.map((row) => `${row.name}\u0000${row.value}`).join('\u0001'),
)
const dirty = computed(() => initialized.value && signature.value !== savedSignature.value)
const saving = computed(() => updateMutation.isPending.value)

function rowId(): number {
  uid += 1
  return uid
}

function valuesOf(list: RootRow[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const row of list) {
    const name = row.name.trim()
    if (!name) continue
    out[name] = row.value
  }
  return out
}

function otherVariables(row: RootRow): Record<string, string> {
  const out: Record<string, string> = {}
  for (const item of rows.value) {
    if (item.id === row.id) continue
    const name = item.name.trim()
    if (!name) continue
    out[name] = item.value
  }
  return out
}

const issues = computed<string[]>(() => {
  const out: string[] = []
  const seen = new Set<string>()
  for (const row of rows.value) {
    const name = row.name.trim()
    if (!name) {
      out.push('变量名不能为空')
      continue
    }
    if (!validVariableName(name)) {
      out.push(`变量名不合法：${name}（只允许字母/数字/下划线/点/短横线）`)
      continue
    }
    if (seen.has(name)) {
      out.push(`变量名重复：${name}`)
      continue
    }
    seen.add(name)
  }
  const values = valuesOf(rows.value)
  const cycle = findVariableCycle(values)
  if (cycle) out.push(`变量循环引用：${cycle.join(' → ')}；变量值不能引用自己`)
  for (const item of findUnresolvedReferences(values)) {
    out.push(`变量「${item.name}」引用了不存在的根变量「${item.ref}」`)
  }
  return out
})

function applyLoaded(values: Record<string, string>): void {
  rows.value = Object.entries(values).map(([name, value]) => ({ id: rowId(), name, value }))
  savedSignature.value = signature.value
  initialized.value = true
}

watch(
  () => query.data.value,
  (data) => {
    if (!data) return
    if (initialized.value && dirty.value) return
    applyLoaded(data.variables ?? {})
  },
  { immediate: true },
)

onMounted(() => {
  try {
    legacyText.value = window.localStorage.getItem(LEGACY_GLOBAL_VARS_KEY) ?? ''
  } catch {
    legacyText.value = ''
  }
})

const showLegacyImport = computed(
  () =>
    Boolean(legacyText.value.trim()) &&
    Object.keys(query.data.value?.variables ?? {}).length === 0 &&
    !updateMutation.isPending.value,
)

const queryError = computed(() =>
  query.isError.value ? describeApiError(query.error.value) : '',
)
const queryErrorPath = computed(() => {
  const error = query.error.value as { details?: { path?: string } } | null
  return error?.details?.path ?? ''
})
const saveError = computed(() =>
  updateMutation.isError.value ? describeApiError(updateMutation.error.value) : '',
)

function addRow(): void {
  let index = rows.value.length + 1
  let name = `root_${index}`
  while (rows.value.some((row) => row.name === name)) {
    index += 1
    name = `root_${index}`
  }
  rows.value = [...rows.value, { id: rowId(), name, value: '' }]
}

function removeRow(row: RootRow): void {
  rows.value = rows.value.filter((item) => item !== row)
}

function setName(row: RootRow, name: string): void {
  row.name = name
}

function setValue(row: RootRow, value: string): void {
  row.value = value
}

async function save(): Promise<void> {
  if (issues.value.length > 0) return
  try {
    await updateMutation.mutateAsync(valuesOf(rows.value))
    savedSignature.value = signature.value
    ElMessage.success('根变量已保存')
  } catch {
    // 统一错误提示 + 表单内 Notice
  }
}

async function importLegacy(): Promise<void> {
  const text = legacyText.value.trim()
  if (!text) return
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    ElMessage.error('旧全局变量不是合法 JSON，已保留在浏览器中，请手动处理。')
    return
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    ElMessage.error('旧全局变量必须是 JSON 对象，已保留在浏览器中。')
    return
  }
  const imported: Record<string, string> = {}
  const importedRows: RootRow[] = []
  for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
    const key = String(name)
    const textValue =
      value === null || value === undefined
        ? ''
        : typeof value === 'string'
          ? value
          : String(value)
    imported[key] = textValue
    importedRows.push({ id: rowId(), name: key, value: textValue })
  }
  const cycle = findVariableCycle(imported)
  if (cycle) {
    ElMessage.error(`旧全局变量存在循环引用：${cycle.join(' → ')}，未导入。`)
    return
  }
  try {
    await updateMutation.mutateAsync(imported)
    rows.value = importedRows
    savedSignature.value = signature.value
    initialized.value = true
    try {
      window.localStorage.removeItem(LEGACY_GLOBAL_VARS_KEY)
    } catch {
      // 忽略隐私模式
    }
    legacyText.value = ''
    ElMessage.success('已把旧全局变量导入根变量')
  } catch {
    // 统一错误提示
  }
}
</script>

<template>
  <div class="root-vars-panel">
    <div class="root-vars-head">
      <div>
        <strong>根变量</strong>
        <span class="hint">最高层变量，供脚本变量默认值/运行参数值引用</span>
      </div>
      <el-button size="small" :icon="Plus" plain @click="addRow">添加</el-button>
    </div>

    <div v-if="query.isLoading.value" class="hint root-vars-loading">正在读取根变量…</div>

    <Notice v-else-if="queryError" severity="danger" title="根变量读取失败">
      {{ queryError }}
      <div class="root-vars-path" v-if="queryErrorPath">文件：{{ queryErrorPath }}</div>
      <template #actions>
        <el-button size="small" @click="query.refetch()">重新读取</el-button>
      </template>
    </Notice>

    <template v-else>
      <div v-if="rows.length === 0" class="hint root-vars-empty">
        还没有根变量。根变量不会自动进入脚本参数表；脚本变量默认值/运行参数值里用
        <code v-pre>{{root.xxx}}</code> 显式引用。
      </div>
      <div v-for="row in rows" :key="row.id" class="root-vars-row">
        <el-input
          :model-value="row.name"
          size="small"
          class="root-vars-name"
          placeholder="root.account"
          @update:model-value="setName(row, $event)"
        />
        <VariableField
          :model-value="row.value"
          :variables="otherVariables(row)"
          source-label="根变量"
          size="small"
          class="root-vars-value"
          placeholder="值，可引用其他根变量"
          @update:model-value="setValue(row, $event)"
        />
        <el-button text size="small" :icon="Delete" title="删除" @click="removeRow(row)" />
      </div>

      <Notice
        v-if="showLegacyImport"
        severity="info"
        variant="compact"
        title="检测到旧版浏览器全局变量"
      >
        可以把旧「变量覆盖」面板里的 JSON 导入根变量；导入成功后删除浏览器旧数据。
        <template #actions>
          <el-button size="small" type="primary" plain @click="importLegacy">导入</el-button>
        </template>
      </Notice>

      <div v-if="issues.length > 0" class="inline-error root-vars-issues">
        <div v-for="issue in issues" :key="issue">{{ issue }}</div>
      </div>
      <div v-if="saveError" class="inline-error root-vars-issues">{{ saveError }}</div>

      <div class="root-vars-foot">
        <span class="hint">
          保存后写入 {{ query.data.value?.path || '~/.autotest/variables.json' }}
        </span>
        <span class="spacer" />
        <span v-if="dirty" class="hint root-vars-dirty">未保存</span>
        <el-button
          size="small"
          type="primary"
          :loading="saving"
          :disabled="!dirty || issues.length > 0 || saving"
          @click="save"
        >
          保存
        </el-button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.root-vars-panel {
  display: flex;
  flex-direction: column;
  gap: 6px;
  container-type: inline-size;
}

.root-vars-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.root-vars-head strong {
  color: var(--ink);
  font-size: 11.5px;
}

.root-vars-head .hint {
  display: block;
  margin-top: 1px;
  line-height: 1.4;
}

.root-vars-row {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.root-vars-name {
  flex: none;
  width: 36%;
  min-width: 96px;
}

.root-vars-value {
  flex: 1;
  min-width: 0;
}

.root-vars-row :deep(.el-button) {
  flex: none;
  padding: 0 4px;
}

.root-vars-empty {
  line-height: 1.5;
}

.root-vars-issues {
  display: flex;
  flex-direction: column;
  gap: 2px;
  line-height: 1.5;
}

.root-vars-foot {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 2px;
}

.root-vars-foot .hint {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.root-vars-dirty {
  color: var(--amber);
}

.root-vars-path {
  margin-top: 4px;
  font-family: var(--mono);
  font-size: 10.5px;
  word-break: break-all;
}
</style>
