<script setup lang="ts">
// 节点信息页（中栏）的标题栏：step N: 名称 + 类型/条件/已禁用标记 + 启用开关 + 节点 ID（可复制）。
// 独立组件，避免 ScriptEditorPage 继续膨胀；启用开关属于节点卡片头，不再放进基本信息字段区。
import { ElMessage } from 'element-plus'
import { computed } from 'vue'

import { copyText } from '@/lib/clipboard'
import type { StepNode } from '@/types/api'
import SignalIcon from '@/components/SignalIcon.vue'
import StatusTag from '@/components/StatusTag.vue'

import { describeWhen } from './lib/condition'
import { NODE_TYPE_META } from './nodeDefaults'

const props = defineProps<{
  /** 节点在完整 steps 数组里的 0-based 下标；界面显示 1-based。 */
  index: number
  node: StepNode
}>()

const emit = defineEmits<{ 'update:enabled': [enabled: boolean] }>()

const meta = computed(() => NODE_TYPE_META[props.node.type])
const title = computed(() => String(props.node.name || '').trim() || meta.value.label)
const stepLabel = computed(() => `step ${props.index + 1}:`)

async function copyNodeId(): Promise<void> {
  const ok = await copyText(props.node.id)
  if (ok) ElMessage.success('已复制节点 ID')
  else ElMessage.error('复制失败，请检查浏览器剪贴板权限')
}
</script>

<template>
  <div class="node-pane-head">
    <div class="node-head-main">
      <div class="node-head-title">
        <span class="node-step">{{ stepLabel }}</span>
        <span class="node-name" :title="title">{{ title }}</span>
        <StatusTag class="node-type-tag" mono :tone="meta.tone" :title="meta.label">
          {{ meta.subtitle }}
        </StatusTag>
        <StatusTag v-if="node.when" class="node-cond-tag" tone="cyan" :title="describeWhen(node.when)">
          条件
        </StatusTag>
        <StatusTag v-if="!node.enabled" class="node-off-tag" tone="gray">已禁用</StatusTag>
      </div>
      <button
        type="button"
        class="node-id"
        :title="`点击复制节点 ID：${node.id}`"
        :aria-label="`复制节点 ID ${node.id}`"
        @click="copyNodeId"
      >
        <code>{{ node.id }}</code>
        <SignalIcon name="copy" :size="10" />
      </button>
    </div>
    <el-switch
      class="node-enable-switch"
      :model-value="node.enabled"
      size="small"
      :title="node.enabled ? '启用节点（关闭后跳过，不计入失败）' : '节点已禁用：运行时会跳过，不计入失败'"
      aria-label="启用/禁用节点"
      @update:model-value="emit('update:enabled', Boolean($event))"
    />
  </div>
</template>

<style scoped>
.node-pane-head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
  min-height: 50px;
  padding: 5px 16px;
  border-bottom: 1px solid var(--line);
  background: var(--panel);
}

.node-head-main {
  display: flex;
  flex-direction: column;
  gap: 1px;
  flex: 1;
  min-width: 0;
}

.node-head-title {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.node-step {
  flex: none;
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.node-name {
  min-width: 0;
  overflow: hidden;
  color: var(--ink);
  font-size: 12.5px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.node-type-tag {
  height: 18px;
  min-width: 38px;
  flex: none;
  justify-content: center;
  padding: 0 5px;
  border-radius: 4px;
  font-family: var(--mono);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.02em;
  text-transform: uppercase;
}

.node-cond-tag,
.node-off-tag {
  height: 17px;
  flex: none;
  padding: 0 5px;
  font-size: 9.5px;
}

.node-id {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  align-self: flex-start;
  max-width: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--muted-2);
  cursor: pointer;
}

.node-id code {
  overflow: hidden;
  font-family: var(--mono);
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.node-id:hover {
  color: var(--ink);
}

.node-enable-switch {
  flex: none;
}
</style>
