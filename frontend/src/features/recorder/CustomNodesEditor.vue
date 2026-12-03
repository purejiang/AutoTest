<script setup lang="ts">
// 转脚本弹窗里的自定义节点编辑器：列表 + 添加/编辑/删除。
// 节点只存在于前端，提交后由页面对 to_script 返回的 ScriptData 追加并用 PUT 写回。
import { computed, ref } from 'vue'

import type { RecordingEvent } from '@/types/api'
import StatusTag from '@/components/StatusTag.vue'
import SignalIcon from '@/components/SignalIcon.vue'

import CustomNodeDialog from './CustomNodeDialog.vue'
import {
  CUSTOM_NODE_TYPE_LIST,
  CUSTOM_NODE_TYPE_META,
  createCustomNodeDraft,
  type CustomNodeDraft,
} from './lib/customNodes'

const props = defineProps<{
  modelValue: CustomNodeDraft[]
  /** 用于给新节点取 anchor（插到会话事件流末尾）。 */
  events?: RecordingEvent[]
}>()

const emit = defineEmits<{ 'update:modelValue': [value: CustomNodeDraft[]] }>()

const dialogOpen = ref(false)
const editingId = ref<string | null>(null)
const editingDraft = computed(
  () => props.modelValue.find((draft) => draft.id === editingId.value) ?? null,
)
const lastAnchorSeq = computed(() => {
  const list = props.events ?? []
  return list.length > 0 ? list[list.length - 1]!.seq : null
})

function openAdd(): void {
  editingId.value = null
  dialogOpen.value = true
}

function openEdit(draft: CustomNodeDraft): void {
  editingId.value = draft.id
  dialogOpen.value = true
}

function remove(draft: CustomNodeDraft): void {
  emit(
    'update:modelValue',
    props.modelValue.filter((item) => item.id !== draft.id),
  )
}

function save(draft: CustomNodeDraft): void {
  if (editingId.value) {
    emit(
      'update:modelValue',
      props.modelValue.map((item) => (item.id === editingId.value ? { ...draft, id: item.id, anchorSeq: item.anchorSeq } : item)),
    )
  } else {
    const created = createCustomNodeDraft(draft.type, props.modelValue, draft.anchorSeq ?? lastAnchorSeq.value)
    emit('update:modelValue', [...props.modelValue, { ...draft, id: created.id }])
  }
  editingId.value = null
}

function typeMeta(draft: CustomNodeDraft) {
  return CUSTOM_NODE_TYPE_META[draft.type] ?? CUSTOM_NODE_TYPE_LIST[0]!
}
</script>

<template>
  <div class="custom-nodes">
    <div class="custom-head">
      <span class="custom-title">自定义节点 <span class="custom-count">{{ modelValue.length }}</span></span>
      <span class="hint">标记的检查点会追加在生成脚本末尾。</span>
      <span class="spacer" />
      <el-button size="small" text @click="openAdd">
        <SignalIcon name="plus" :size="13" />
        自定义节点
      </el-button>
    </div>

    <div v-if="modelValue.length === 0" class="custom-empty">
      还没有自定义节点；需要检查关键页面时可在录制中标记，或在这里直接添加。
    </div>

    <div v-else class="custom-list">
      <div v-for="draft in modelValue" :key="draft.id" class="custom-row">
        <StatusTag :tone="typeMeta(draft).tone">{{ typeMeta(draft).label.split(' ')[0] }}</StatusTag>
        <span class="custom-name" :title="draft.name">{{ draft.name }}</span>
        <span class="custom-target" :title="draft.target">{{ draft.target || '—' }}</span>
        <div class="custom-actions">
          <el-button size="small" text @click="openEdit(draft)">编辑</el-button>
          <el-button size="small" text type="danger" @click="remove(draft)">删除</el-button>
        </div>
      </div>
    </div>

    <CustomNodeDialog
      v-model:open="dialogOpen"
      :initial-draft="editingDraft"
      :anchor-seq="lastAnchorSeq"
      @add="save"
    />
  </div>
</template>

<style scoped>
.custom-nodes {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.custom-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.custom-head .hint {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.custom-title {
  flex: none;
  color: var(--ink);
  font-size: 11.5px;
  font-weight: 600;
}

.custom-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 8px;
  background: var(--panel-3);
  color: var(--muted);
  font-family: var(--mono);
  font-size: 9px;
}

.custom-head .spacer {
  flex: 1;
}

.custom-empty {
  padding: 7px 9px;
  border: 1px dashed var(--line);
  border-radius: 6px;
  color: var(--muted-2);
  font-size: 10.5px;
  line-height: 1.5;
}

.custom-list {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--line);
  border-radius: 7px;
  overflow: hidden;
}

.custom-row {
  display: grid;
  grid-template-columns: 76px minmax(0, 1fr) minmax(0, 1fr) auto;
  align-items: center;
  gap: 7px;
  padding: 4px 7px;
  border-bottom: 1px solid var(--line-soft);
  background: var(--panel-2);
}

.custom-row:last-child {
  border-bottom: 0;
}

.custom-name,
.custom-target {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--ink);
  font-size: 11px;
}

.custom-target {
  color: var(--muted);
  font-family: var(--mono);
  font-size: 10.5px;
}

.custom-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}
</style>