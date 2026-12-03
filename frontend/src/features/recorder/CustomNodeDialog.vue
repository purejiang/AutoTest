<script setup lang="ts">
// 会话态「标记节点」弹窗：录到一半时把关键检查点记成自定义节点（前端暂存，
// 停止录制后在转脚本弹窗里一起追加到生成的脚本；不改 to_script 请求）。
import { computed, ref, watch } from 'vue'

import {
  CUSTOM_NODE_TYPE_LIST,
  CUSTOM_NODE_TYPE_META,
  createCustomNodeDraft,
  validateCustomNode,
  type CustomNodeDraft,
  type CustomNodeType,
} from './lib/customNodes'

const props = withDefaults(
  defineProps<{
    open: boolean
    anchorSeq?: number | null
    /** 传入时进入编辑态（名称/类型/目标回填）。 */
    initialDraft?: CustomNodeDraft | null
  }>(),
  { anchorSeq: null, initialDraft: null },
)

const emit = defineEmits<{
  'update:open': [value: boolean]
  add: [draft: CustomNodeDraft]
}>()

const type = ref<CustomNodeType>('assert')
const name = ref('')
const target = ref('')
const touched = ref(false)

const meta = computed(() => CUSTOM_NODE_TYPE_META[type.value])
const editing = computed(() => Boolean(props.initialDraft))
const dialogTitle = computed(() => (editing.value ? '编辑自定义节点' : '标记自定义节点'))
const submitLabel = computed(() => (editing.value ? '保存节点' : '标记节点'))
const draft = computed<CustomNodeDraft>(() => ({
  id: 'pending',
  type: type.value,
  name: name.value,
  target: target.value,
  anchorSeq: props.anchorSeq ?? null,
}))
const error = computed(() => validateCustomNode(draft.value))
const valid = computed(() => error.value === null)

watch(
  () => props.open,
  (open) => {
    if (!open) return
    type.value = props.initialDraft?.type ?? 'assert'
    name.value = props.initialDraft?.name ?? ''
    target.value = props.initialDraft?.target ?? ''
    touched.value = false
  },
)

function close(): void {
  emit('update:open', false)
}

function submit(): void {
  touched.value = true
  if (!valid.value) return
  emit('add', { ...draft.value })
  close()
}
</script>

<template>
  <el-dialog
    :model-value="open"
    :title="dialogTitle"
    width="440px"
    append-to-body
    @update:model-value="emit('update:open', $event)"
  >
    <el-form label-position="top" size="small" @submit.prevent="submit">
      <div class="mark-hint">标记只在前端暂存；停止录制后可在「转为脚本」里调整，并随生成脚本一起写入。</div>

      <el-form-item label="类型">
        <el-select v-model="type" style="width: 100%">
          <el-option
            v-for="item in CUSTOM_NODE_TYPE_LIST"
            :key="item.type"
            :value="item.type"
            :label="item.label"
          />
        </el-select>
      </el-form-item>

      <el-form-item label="名称" required>
        <el-input v-model="name" maxlength="100" placeholder="例如：检查会员标识" @input="touched = true" />
      </el-form-item>

      <el-form-item :label="meta.targetLabel" :required="meta.targetRequired">
        <el-input
          v-model="target"
          maxlength="200"
          :placeholder="
            type === 'wait'
              ? '1000'
              : type === 'input'
                ? '要输入的文本'
                : type === 'screenshot'
                  ? '留空使用默认命名'
                  : '元素文本，如：会员'
          "
          @input="touched = true"
          @keyup.enter="submit"
        />
        <div class="hint">{{ meta.targetHint }}</div>
      </el-form-item>

      <div v-if="touched && error" class="mark-error" role="alert">{{ error }}</div>
    </el-form>

    <template #footer>
      <el-button @click="close">取消</el-button>
      <el-button type="primary" :disabled="!valid" @click="submit">{{ submitLabel }}</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.mark-hint {
  margin-bottom: 10px;
  color: var(--muted);
  font-size: 11px;
  line-height: 1.55;
}

.mark-error {
  color: var(--fail);
  font-size: 11px;
}
</style>