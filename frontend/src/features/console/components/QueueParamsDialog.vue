<script setup lang="ts">
// 运行队列「必填参数预检」弹窗：一次列出所有缺少必填变量的队列项，逐项补齐后再运行。
// 只校验脚本声明的 required_variables；可选变量/根变量解析不在前端伪造（后端按 effective 校验）。
import { computed, ref, watch } from 'vue'

import { useRootVariables } from '@/api/variables'
import VariableField from '@/components/VariableField.vue'

import { draftStillMissing, type QueueParamGap } from '../lib/runParams'

const props = defineProps<{
  open: boolean
  /** 缺少必填参数的队列项（顺序与队列一致）。 */
  gaps: QueueParamGap[]
}>()

const emit = defineEmits<{
  close: []
  /** values: uid -> 本次填写的变量（只含非空）；run=true 表示补齐后立即运行队列。 */
  save: [values: Record<string, Record<string, string>>, run: boolean]
}>()

const drafts = ref<Record<string, Record<string, string>>>({})

// 补齐值也可引用根变量 + 该脚本默认值/同脚本其他参数（后端最终解析）。
const rootQuery = useRootVariables()
const rootVariables = computed<Record<string, string>>(() => rootQuery.data.value?.variables ?? {})

function variablesFor(gap: QueueParamGap, name: string): Record<string, string> {
  const out: Record<string, string> = { ...rootVariables.value }
  for (const [key, value] of Object.entries(gap.defaults ?? {})) {
    if (key !== name && String(value ?? '').trim()) out[key] = String(value)
  }
  for (const [key, value] of Object.entries(drafts.value[gap.uid] ?? {})) {
    if (key !== name && String(value ?? '').trim()) out[key] = String(value)
  }
  return out
}

watch(
  () => props.open,
  (open) => {
    if (!open) return
    const next: Record<string, Record<string, string>> = {}
    for (const gap of props.gaps) {
      next[gap.uid] = {}
      // 预填队列里已有的覆盖值（缺失项通常为空，但同一条目可能还有别的已填项）。
      for (const name of gap.missing) {
        if (gap.overrides[name]) next[gap.uid][name] = gap.overrides[name]
      }
    }
    drafts.value = next
  },
)

const remainingCount = computed(() =>
  props.gaps.reduce((total, gap) => total + draftStillMissing(gap, drafts.value[gap.uid] ?? {}).length, 0),
)

function setValue(gap: QueueParamGap, name: string, value: string): void {
  const next = { ...drafts.value }
  next[gap.uid] = { ...(next[gap.uid] ?? {}), [name]: value }
  drafts.value = next
}

function save(run: boolean): void {
  if (run && remainingCount.value > 0) return
  const values: Record<string, Record<string, string>> = {}
  for (const gap of props.gaps) values[gap.uid] = drafts.value[gap.uid] ?? {}
  emit('save', values, run)
}
</script>

<template>
  <el-dialog
    :model-value="open"
    title="补齐必填运行参数"
    width="560px"
    append-to-body
    class="console-queue-params-dialog"
    @update:model-value="(value: boolean) => !value && emit('close')"
  >
    <p class="console-hint" style="margin: -6px 0 12px">
      以下队列项声明的必填变量，在脚本默认值与队列覆盖里都为空。补齐后运行队列才不会在中途失败；
      只校验脚本的必填变量；用 <code v-pre>{{ }}</code> 按钮可插入根变量引用（运行时解析）。
    </p>

    <div v-for="gap in gaps" :key="gap.uid" class="console-param-gap">
      <div class="console-param-gap-head">
        <strong>{{ gap.scriptName }}</strong>
        <span class="tag amber">{{ gap.missing.length }} 个必填项</span>
      </div>
      <div v-for="name in gap.missing" :key="name" class="console-param-field">
        <label>
          <span class="mono">{{ name }}</span>
          <span class="tag amber">必填</span>
        </label>
        <VariableField
          :model-value="drafts[gap.uid]?.[name] ?? ''"
          :variables="variablesFor(gap, name)"
          source-label="根变量 / 脚本默认值"
          size="small"
          :aria-label="name"
          placeholder="填写必填值（脚本默认值为空）"
          @update:model-value="(value: string) => setValue(gap, name, value)"
        />
      </div>
    </div>

    <template #footer>
      <div class="console-dialog-foot">
        <span v-if="remainingCount > 0" class="console-hint" aria-live="polite">
          还差 {{ remainingCount }} 个必填参数
        </span>
        <span class="spacer" />
        <el-button size="small" @click="emit('close')">取消</el-button>
        <el-button size="small" @click="save(false)">仅保存</el-button>
        <el-button
          size="small"
          type="primary"
          :disabled="remainingCount > 0"
          @click="save(true)"
        >
          保存并运行队列
        </el-button>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.console-param-gap {
  padding: 10px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--panel-2);
}

.console-param-gap + .console-param-gap {
  margin-top: 8px;
}

.console-param-gap-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}

.console-param-gap-head strong {
  color: var(--ink);
  font-size: 12px;
  font-weight: 600;
}

.console-param-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 7px;
}

.console-param-field label {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--muted);
  font-size: 11px;
}

.console-param-field label .tag {
  height: 16px;
  padding: 0 5px;
  font-size: 9px;
}
</style>