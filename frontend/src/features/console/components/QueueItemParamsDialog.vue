<script setup lang="ts">
// 队列项运行参数：脚本声明的变量可覆盖，留空 = 用脚本默认值；必填为空会在运行时被后端拒绝，这里先提示。
import { computed, ref, watch } from 'vue'

import { useRootVariables } from '@/api/variables'
import type { Script } from '@/types/api'
import VariableField from '@/components/VariableField.vue'

const props = defineProps<{
  open: boolean
  script: Script | null
  variables: Record<string, string>
}>()

const emit = defineEmits<{
  close: []
  save: [variables: Record<string, string>]
}>()

const draft = ref<Record<string, string>>({})

// 值可引用根变量 + 本次队列项里的其他参数（后端创建运行时解析）。
const rootQuery = useRootVariables()
const rootVariables = computed<Record<string, string>>(() => rootQuery.data.value?.variables ?? {})

/** 当前行可插入的引用：根变量 + 其他参数的当前值/脚本默认值（排除自身）。 */
function variablesFor(name: string): Record<string, string> {
  const out: Record<string, string> = { ...rootVariables.value }
  for (const [key, raw] of Object.entries(declared.value)) {
    const value = key in draft.value ? draft.value[key] : raw
    if (key !== name && String(value ?? '').trim()) out[key] = String(value)
  }
  for (const [key, raw] of Object.entries(draft.value)) {
    if (key !== name && !(key in out) && String(raw ?? '').trim()) out[key] = String(raw)
  }
  return out
}

const declared = computed<Record<string, string>>(() => props.script?.data?.variables ?? {})
const required = computed(() => new Set(props.script?.data?.required_variables ?? []))
const names = computed(() => Object.keys(declared.value))

watch(
  () => props.open,
  (open) => {
    if (open) draft.value = { ...props.variables }
  },
)

function save(): void {
  const values: Record<string, string> = {}
  for (const name of names.value) {
    const value = String(draft.value[name] ?? '').trim()
    if (value) values[name] = value
  }
  emit('save', values)
  emit('close')
}
</script>

<template>
  <el-dialog
    :model-value="open"
    :title="`运行参数 · ${script?.name || '脚本'}`"
    width="460px"
    append-to-body
    @update:model-value="(value: boolean) => !value && emit('close')"
  >
    <p class="console-hint" style="margin: -6px 0 12px">
      只覆盖本次队列运行的变量；留空用脚本默认值。值可用右侧 <code v-pre>{{ }}</code>
      按钮插入根变量/其他参数引用（运行时解析），运行仍由右侧「运行队列」触发。
    </p>

    <div v-if="names.length === 0" class="console-hint">该脚本没有声明运行变量。</div>

    <div v-for="name in names" :key="name" class="console-field">
      <label>
        <span class="mono">{{ name }}</span>
        <span v-if="required.has(name)" class="tag amber">必填</span>
        <span v-else class="console-xs">默认：{{ declared[name] || '（空）' }}</span>
      </label>
      <VariableField
        :model-value="draft[name] ?? ''"
        :variables="variablesFor(name)"
        source-label="根变量 / 本次参数"
        size="small"
        :aria-label="name"
        :placeholder="declared[name] || '留空使用默认值'"
        @update:model-value="(value: string) => (draft[name] = value)"
      />
    </div>

    <template #footer>
      <div class="console-dialog-foot">
        <span class="spacer" />
        <el-button size="small" @click="emit('close')">取消</el-button>
        <el-button size="small" type="primary" @click="save">保存到队列项</el-button>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.console-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 10px;
}

.console-field label {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--muted);
  font-size: 11px;
}
</style>