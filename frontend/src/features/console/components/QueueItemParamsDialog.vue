<script setup lang="ts">
// 队列项运行参数：脚本声明的变量可覆盖，留空 = 用脚本默认值；必填为空会在运行时被后端拒绝，这里先提示。
import { computed, ref, watch } from 'vue'

import type { Script } from '@/types/api'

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
      只覆盖本次队列运行的变量；留空用脚本默认值。运行仍由右侧「运行队列」触发。
    </p>

    <div v-if="names.length === 0" class="console-hint">该脚本没有声明运行变量。</div>

    <div v-for="name in names" :key="name" class="console-field">
      <label :for="`queue-var-${name}`">
        <span class="mono">{{ name }}</span>
        <span v-if="required.has(name)" class="tag amber">必填</span>
        <span v-else class="console-xs">默认：{{ declared[name] || '（空）' }}</span>
      </label>
      <el-input
        :id="`queue-var-${name}`"
        v-model="draft[name]"
        size="small"
        :placeholder="declared[name] || '留空使用默认值'"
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