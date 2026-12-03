<script setup lang="ts">
// 「运行参数」弹窗：主脚本声明变量就是本次运行的固定参数表。
// 只能改值，不能临时增删/改名；值可显式引用根变量或同表其他参数，后端在创建运行时最终解析。
import { computed, ref, watch } from 'vue'

import type { Script } from '@/types/api'
import {
  collectUsedVariables,
  declaredVariables,
  diffOverrides,
  loadRememberedRunVars,
  missingVariables,
  parseVariableNames,
  resolveVariables,
  saveRememberedRunVars,
} from '@/lib/scriptVars'
import Notice from '@/components/Notice.vue'
import VariableField from '@/components/VariableField.vue'

const props = withDefaults(
  defineProps<{
    open: boolean
    script: Script | null
    deviceSerial?: string | null
    /** 根变量（只用于预填/引用选择；实际解析在后端创建运行时完成）。 */
    rootVariables?: Record<string, string>
    /** 父组件正在创建运行。 */
    starting?: boolean
  }>(),
  { deviceSerial: null, rootVariables: () => ({}), starting: false },
)

const emit = defineEmits<{ close: []; start: [variables: Record<string, string>] }>()

interface ParamRow {
  key: string
  name: string
  value: string
}

const rows = ref<ParamRow[]>([])
let uid = 0

const declared = computed<Record<string, string>>(() =>
  declaredVariables(props.script?.data?.variables),
)
const stepsUsed = computed<string[]>(() => collectUsedVariables(props.script?.data?.steps ?? []))
const missingDeclared = computed<string[]>(() => missingVariables(declared.value, stepsUsed.value))

function nextKey(): string {
  uid += 1
  return `param-${uid}`
}

function valuesFromRows(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const row of rows.value) out[row.name] = row.value
  return out
}

const values = computed<Record<string, string>>(() => valuesFromRows())
const resolution = computed(() => resolveVariables(values.value, props.rootVariables))
const cycle = computed(() => resolution.value.cycle)
const cycleHint = computed(() => {
  const path = cycle.value
  if (!path || path.length < 2 || path[0] !== path[1]) return ''
  if (!(path[0] in props.rootVariables)) return ''
  return `根变量「${path[0]}」与脚本变量同名，建议给根变量加 root. 前缀换名。`
})
const unresolved = computed(() => resolution.value.unresolved)
const requiredNames = computed<Set<string>>(
  () => new Set(props.script?.data?.required_variables ?? []),
)
const missingRequired = computed<string[]>(() =>
  [...requiredNames.value].filter(
    (name) => String(resolution.value.values[name] ?? '').trim() === '',
  ),
)
const previewRows = computed(() =>
  Object.entries(values.value)
    .filter(([, raw]) => parseVariableNames(raw).length > 0)
    .map(([name, raw]) => ({ name, raw, resolved: resolution.value.values[name] ?? raw })),
)
const blocked = computed(
  () =>
    missingDeclared.value.length > 0 ||
    cycle.value !== null ||
    unresolved.value.length > 0 ||
    missingRequired.value.length > 0,
)
const overridesCount = computed(
  () => Object.keys(diffOverrides(declared.value, values.value)).length,
)

function rebuild(): void {
  const remembered = props.script ? loadRememberedRunVars(props.script.id) : {}
  rows.value = Object.entries(declared.value).map(([name, value]) => ({
    key: nextKey(),
    name,
    value: name in remembered ? remembered[name] : value,
  }))
}

watch(
  () => [props.open, props.script?.id] as const,
  ([open]) => {
    if (open) rebuild()
  },
  { immediate: true },
)

function setRowValue(row: ParamRow, value: string): void {
  row.value = value
}

function resetRow(row: ParamRow): void {
  row.value = declared.value[row.name] ?? ''
}

function resetToScriptDefaults(): void {
  if (props.script) saveRememberedRunVars(props.script.id, {})
  rows.value = Object.entries(declared.value).map(([name, value]) => ({
    key: nextKey(),
    name,
    value,
  }))
}

/** 当前行可引用的变量：根变量 + 本次参数表其他值（排除当前行自身）。 */
function variablesForRow(row: ParamRow): Record<string, string> {
  const out: Record<string, string> = { ...props.rootVariables, ...values.value }
  delete out[row.name]
  return out
}

function start(): void {
  if (blocked.value) return
  const overrides = diffOverrides(declared.value, values.value)
  if (props.script) saveRememberedRunVars(props.script.id, overrides)
  emit('start', overrides)
}
</script>

<template>
  <el-dialog
    :model-value="open"
    title="运行参数"
    width="660px"
    append-to-body
    class="run-params-dialog"
    @update:model-value="!$event && emit('close')"
  >
    <div class="param-head">
      <div class="param-script">
        <strong>{{ script?.name || script?.id || '—' }}</strong>
        <span class="hint">{{ script?.id }}</span>
      </div>
      <span class="hint">
        {{ deviceSerial ? `设备 ${deviceSerial}` : '未选择设备' }} · 只发送与脚本默认值不同的项
      </span>
    </div>

    <Notice
      v-if="missingDeclared.length > 0"
      class="param-alert"
      severity="warning"
      title="脚本里用到但未声明的变量"
    >
      节点只能引用本脚本声明的变量：{{ missingDeclared.join('、') }}。请先到脚本设置里声明这些变量，再开始运行。
    </Notice>

    <Notice v-if="cycle" class="param-alert" severity="danger" title="变量循环引用">
      {{ cycle.join(' → ') }}：变量值不能引用自己，请改成具体值。
      <div v-if="cycleHint" class="hint">{{ cycleHint }}</div>
    </Notice>

    <Notice
      v-if="missingRequired.length > 0"
      class="param-alert"
      severity="danger"
      title="必填参数不能为空"
    >
      {{ missingRequired.join('、') }}：解析后为空或纯空白，请填写后再开始运行。
    </Notice>

    <Notice
      v-if="unresolved.length > 0"
      class="param-alert"
      severity="warning"
      title="变量引用了不存在的名字"
    >
      <span v-for="item in unresolved" :key="`${item.name}-${item.ref}`" class="param-unresolved">
        {{ item.name }} → {{ item.ref }}
      </span>
      <div class="hint">请补充根变量，或修正参数值里的 <code v-pre>{{...}}</code> 引用。</div>
    </Notice>

    <div class="param-toolbar">
      <span class="hint">
        参数名由脚本设置固定；值可写
        <code v-pre>{{root.xxx}}</code>
        引用根变量，或引用本次其他参数。
      </span>
      <span class="spacer" />
      <el-button size="small" text @click="resetToScriptDefaults">恢复脚本默认</el-button>
    </div>

    <div v-if="rows.length === 0" class="param-empty hint">
      脚本没有声明变量，本次运行无需传参。
    </div>
    <div v-else class="param-list">
      <div v-for="row in rows" :key="row.key" class="param-row">
        <div class="param-name-wrap">
          <span class="param-name code-text" :title="row.name">{{ row.name }}</span>
          <span v-if="requiredNames.has(row.name)" class="param-required">必填</span>
        </div>
        <span class="param-eq">=</span>
        <VariableField
          :variables="variablesForRow(row)"
          :model-value="row.value"
          size="small"
          source-label="可引用变量"
          :placeholder="declared[row.name] || '值'"
          class="param-value"
          @update:model-value="setRowValue(row, $event)"
        />
        <el-button
          text
          size="small"
          :disabled="row.value === (declared[row.name] ?? '')"
          @click="resetRow(row)"
        >
          默认
        </el-button>
      </div>
    </div>

    <div v-if="previewRows.length > 0" class="param-preview">
      <span class="hint">实际运行值：</span>
      <span v-for="item in previewRows" :key="`preview-${item.name}`" class="param-preview-item">
        <code class="code-text">{{ item.name }}</code> = {{ item.resolved || '（空）' }}
      </span>
    </div>

    <template #footer>
      <span class="param-foot-hint">{{
        overridesCount > 0 ? `将覆盖 ${overridesCount} 项` : '使用脚本默认值（含根变量引用）'
      }}</span>
      <el-button @click="emit('close')">取消</el-button>
      <el-button type="primary" :loading="starting" :disabled="blocked || starting" @click="start">
        开始运行
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.param-head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 8px;
}

.param-script {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
}

.param-script strong {
  color: var(--ink);
  font-size: 12.5px;
}

.param-alert {
  margin-bottom: 8px;
}

.param-unresolved {
  display: inline-block;
  margin-right: 8px;
  font-family: var(--mono);
  font-size: 11px;
}

.param-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 4px 0 6px;
}

.param-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.param-row {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.param-name-wrap {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: none;
  width: 30%;
  min-width: 0;
}

.param-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--ink);
  font-family: var(--mono);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.param-required {
  flex: none;
  padding: 0 4px;
  border-radius: 4px;
  background: var(--amber-soft);
  color: var(--amber);
  font-size: 9px;
  line-height: 14px;
}

.param-eq {
  flex: none;
  color: var(--muted-2);
  font-size: 11px;
}

.param-value {
  flex: 1;
  min-width: 0;
}

.param-preview {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 8px;
  padding-top: 7px;
  border-top: 1px solid var(--line-soft);
}

.param-preview-item {
  color: var(--muted);
  font-size: 11px;
}

.param-empty {
  margin: 4px 0 2px;
  line-height: 1.5;
}

.param-foot-hint {
  margin-right: auto;
  color: var(--muted-2);
  font-size: 10.5px;
}

:global(.run-params-dialog .el-dialog__footer) {
  display: flex;
  align-items: center;
  gap: 8px;
}

@media (max-width: 720px) {
  :global(.run-params-dialog) {
    max-width: 96vw;
  }
}
</style>
