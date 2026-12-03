<script setup lang="ts">
// 转脚本弹窗里的自定义节点行（对齐 dialog-convert `.conv-node`）：
// 类型下拉 + 名称 + 目标行内编辑，删除按钮；新增由弹窗头部「+ 自定义节点」调用 add()。
import { computed } from 'vue'

import type { RecordingEvent } from '@/types/api'
import SignalIcon from '@/components/SignalIcon.vue'

import {
  CUSTOM_NODE_TYPE_LIST,
  CUSTOM_NODE_TYPE_META,
  createCustomNodeDraft,
  type CustomNodeDraft,
  type CustomNodeType,
} from './lib/customNodes'

const props = defineProps<{
  modelValue: CustomNodeDraft[]
  /** 用于给新节点取 anchor（插到会话事件流末尾）。 */
  events?: RecordingEvent[]
}>()

const emit = defineEmits<{ 'update:modelValue': [value: CustomNodeDraft[]] }>()

const anchorSeq = computed(() => {
  const list = props.events ?? []
  return list.length > 0 ? list[list.length - 1]!.seq : null
})

function add(): void {
  const created = createCustomNodeDraft('assert', props.modelValue, anchorSeq.value)
  emit('update:modelValue', [...props.modelValue, created])
}

function remove(id: string): void {
  emit(
    'update:modelValue',
    props.modelValue.filter((draft) => draft.id !== id),
  )
}

function update(id: string, patch: Partial<CustomNodeDraft>): void {
  emit(
    'update:modelValue',
    props.modelValue.map((draft) => (draft.id === id ? { ...draft, ...patch } : draft)),
  )
}

function shortLabel(type: CustomNodeType): string {
  return (CUSTOM_NODE_TYPE_META[type]?.label ?? type).split(' ')[0] ?? type
}

function targetPlaceholder(type: CustomNodeType): string {
  return CUSTOM_NODE_TYPE_META[type]?.targetLabel ?? '目标'
}

defineExpose({ add })
</script>

<template>
  <template v-for="draft in modelValue" :key="draft.id">
    <div class="conv-node is-custom">
      <el-select
        :model-value="draft.type"
        size="small"
        class="cn-type"
        @update:model-value="update(draft.id, { type: $event as CustomNodeType })"
      >
        <el-option
          v-for="item in CUSTOM_NODE_TYPE_LIST"
          :key="item.type"
          :value="item.type"
          :label="shortLabel(item.type)"
        />
      </el-select>
      <el-input
        :model-value="draft.name"
        size="small"
        maxlength="100"
        placeholder="节点名称，如：检查会员标识"
        @update:model-value="update(draft.id, { name: $event })"
      />
      <el-input
        :model-value="draft.target"
        size="small"
        maxlength="200"
        :placeholder="targetPlaceholder(draft.type)"
        @update:model-value="update(draft.id, { target: $event })"
      />
      <button type="button" class="cn-del" aria-label="删除自定义节点" title="删除" @click="remove(draft.id)">
        <SignalIcon name="trash" :size="13" />
      </button>
    </div>
  </template>
</template>

<style scoped>
.conv-node {
  display: grid;
  grid-template-columns: 78px minmax(0, 1fr) 150px 22px;
  gap: 8px;
  align-items: center;
  padding: 5px 0;
  border-bottom: 1px solid var(--line-soft);
}

.cn-del {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--muted-2);
  cursor: pointer;
}

.cn-del:hover {
  background: var(--fail-soft);
  color: var(--fail);
}
</style>