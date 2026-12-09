<script setup lang="ts">
import { computed } from 'vue'
import { Delete, Plus, RefreshLeft } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'

import VariableField from '@/components/VariableField.vue'

const props = withDefaults(
  defineProps<{
    value: Record<string, string>
    keyPlaceholder?: string
    valuePlaceholder?: string
    emptyHint?: string
    /** 值输入框是否提供「{{ }}」变量按钮（脚本设置里声明变量时不需要）。 */
    variablePicker?: boolean
    /**
     * 值输入框可引用的变量来源（根变量 + 同表其他变量等）。
     * 不传时沿用上层 ScriptEditorPage 的脚本变量上下文（sub_script 映射用）。
     */
    variableSources?: Record<string, string> | ((key: string) => Record<string, string>)
    /** 变量来源文案，如「根变量 / 脚本变量」。 */
    sourceLabel?: string
    /** 固定展示的子变量名（如 sub_script 子脚本变量）；未覆盖时显示继承默认值。 */
    presetKeys?: string[]
    /** presetKeys 的默认值，用于占位提示。 */
    presetDefaults?: Record<string, string>
    /** 是否允许手动添加额外变量；固定变量场景（如 sub_script）可关闭。 */
    allowAdd?: boolean
    /** 空值是否等于“不设置”：为 true 时清空输入即删除该 key（sub_script 变量覆盖用）。 */
    emptyMeansUnset?: boolean
    /**
     * 必填参数名集合。传了（包括空数组）才显示每行的「必填」开关；
     * 修改会通过 change 事件同时回传 value + requiredKeys，避免两次 patch 丢更新。
     */
    requiredKeys?: string[]
  }>(),
  {
    keyPlaceholder: '变量名',
    valuePlaceholder: '值（运行时可被请求覆盖）',
    emptyHint: '暂无变量',
    variablePicker: false,
    variableSources: undefined,
    sourceLabel: '',
    presetKeys: () => [],
    presetDefaults: () => ({}),
    allowAdd: true,
    emptyMeansUnset: false,
    requiredKeys: undefined,
  },
)

const emit = defineEmits<{
  'update:value': [value: Record<string, string>]
  change: [value: Record<string, string>, requiredKeys: string[]]
}>()

const presetSet = computed(() => new Set(props.presetKeys))
const requiredMode = computed(() => props.requiredKeys !== undefined)
const requiredSet = computed(() => new Set(props.requiredKeys ?? []))
const displayKeys = computed(() => {
  const seen = new Set<string>()
  const keys: string[] = []
  for (const key of props.presetKeys) {
    if (!seen.has(key)) {
      seen.add(key)
      keys.push(key)
    }
  }
  for (const key of Object.keys(props.value)) {
    if (!seen.has(key)) {
      seen.add(key)
      keys.push(key)
    }
  }
  return keys
})

function isPreset(key: string): boolean {
  return presetSet.value.has(key)
}

function isRequired(key: string): boolean {
  return requiredSet.value.has(key)
}

/** 必填模式（脚本变量）用 change 一次回传 value+required；否则保持原有 update:value。 */
function commit(value: Record<string, string>, requiredKeys = props.requiredKeys ?? []): void {
  if (requiredMode.value) emit('change', value, requiredKeys)
  else emit('update:value', value)
}

function toggleRequired(key: string, checked: boolean): void {
  const next = new Set(props.requiredKeys ?? [])
  if (checked) next.add(key)
  else next.delete(key)
  commit({ ...props.value }, [...next])
}

function placeholderFor(key: string): string {
  if (!isPreset(key)) return props.valuePlaceholder
  if (key in props.presetDefaults) {
    const fallback = props.presetDefaults[key]
    return fallback ? `不传（子脚本默认：${fallback}）` : '不传（子脚本默认：空）'
  }
  return '脚本里用到但未声明；不传会保持原样'
}

/** 当前行可引用的变量：调用方给的来源里去掉当前变量本身，避免自引用。 */
function variablesFor(key: string): Record<string, string> | undefined {
  if (!props.variableSources) return undefined
  const base =
    typeof props.variableSources === 'function' ? props.variableSources(key) : props.variableSources
  const next = { ...base }
  delete next[key]
  return next
}

function renameKey(oldKey: string, nextKey: string): void {
  if (nextKey === oldKey) return
  if (nextKey && nextKey in props.value) {
    ElMessage.warning(`变量名「${nextKey}」已存在`)
    return
  }
  const next: Record<string, string> = {}
  for (const [key, itemValue] of Object.entries(props.value)) {
    next[key === oldKey ? nextKey : key] = itemValue
  }
  let nextRequired = (props.requiredKeys ?? []).filter((name) => name !== oldKey)
  if (nextKey && isRequired(oldKey)) nextRequired = [...nextRequired, nextKey]
  commit(next, nextRequired)
}

function setValue(key: string, nextValue: string): void {
  if (props.emptyMeansUnset && nextValue === '') {
    // 留空 = 不传：删掉该 key，让子脚本回退到自己的默认值。
    removeKey(key)
    return
  }
  commit({ ...props.value, [key]: nextValue })
}

function removeKey(key: string): void {
  const next = { ...props.value }
  delete next[key]
  commit(
    next,
    (props.requiredKeys ?? []).filter((name) => name !== key),
  )
}

function addKey(): void {
  let index = Object.keys(props.value).length + 1
  let key = `var_${index}`
  while (key in props.value) {
    index += 1
    key = `var_${index}`
  }
  commit({ ...props.value, [key]: '' })
}
</script>

<template>
  <div class="kv-editor">
    <div v-if="displayKeys.length === 0" class="hint">{{ emptyHint }}</div>
    <div v-for="key in displayKeys" :key="`kv-${key}`" class="kv-row">
      <code v-if="isPreset(key)" class="kv-preset-key" :title="key">{{ key }}</code>
      <el-input
        v-else
        :model-value="key"
        size="small"
        :placeholder="keyPlaceholder"
        @update:model-value="renameKey(key, $event)"
      />
      <VariableField
        v-if="variablePicker"
        :model-value="value[key] ?? ''"
        :variables="variablesFor(key)"
        :source-label="sourceLabel"
        size="small"
        :placeholder="placeholderFor(key)"
        @update:model-value="setValue(key, $event)"
      />
      <el-input
        v-else
        :model-value="value[key] ?? ''"
        size="small"
        :placeholder="placeholderFor(key)"
        @update:model-value="setValue(key, $event)"
      />
      <span
        v-if="requiredMode"
        class="kv-required"
        title="必填：开始运行前会校验不能为空"
      >
        <el-switch
          size="small"
          :model-value="isRequired(key)"
          aria-label="是否必填"
          @update:model-value="toggleRequired(key, Boolean($event))"
        />
        <span>必填</span>
      </span>
      <el-button
        v-if="isPreset(key)"
        size="small"
        :icon="RefreshLeft"
        title="恢复继承"
        :disabled="!(key in value)"
        @click="removeKey(key)"
      />
      <el-button v-else size="small" :icon="Delete" title="删除" @click="removeKey(key)" />
    </div>
    <el-button v-if="allowAdd" size="small" :icon="Plus" plain @click="addKey">添加变量</el-button>
  </div>
</template>

<style scoped>
.kv-editor {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
}
.kv-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
/* 名称列固定 108px：抽屉 520px 时把宽度让给值和「必填」，不再按百分比挤压 */
.kv-row .el-input:first-child,
.kv-preset-key {
  width: 108px;
  flex: none;
}

.kv-preset-key {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--muted);
  font-size: 11px;
}

.kv-row .variable-field {
  flex: 1;
  min-width: 0;
}

.kv-required {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex: none;
  color: var(--muted-2);
  font-size: 10.5px;
  white-space: nowrap;
  cursor: pointer;
}
</style>
