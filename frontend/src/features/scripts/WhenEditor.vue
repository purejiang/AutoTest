<script setup lang="ts">
// 执行条件编辑：默认折叠，只显示类型摘要；展开后才渲染模式 / 超时 / 递归条件。
// 条件模型与校验沿用 lib/condition.ts + ConditionNodeEditor，不在本组件里重写校验。
import { computed, ref } from 'vue'

import StatusTag from '@/components/StatusTag.vue'
import SignalIcon from '@/components/SignalIcon.vue'

import {
  collapsedConditionSummary,
  createDefaultWhen,
  describeWhen,
} from './lib/condition'
import type { When } from '@/types/api'

import ConditionNodeEditor from './ConditionNodeEditor.vue'

const props = defineProps<{ modelValue: When | null }>()
const emit = defineEmits<{ 'update:modelValue': [value: When | null] }>()

const expanded = ref(false)
const enabled = computed(() => props.modelValue !== null)
const summary = computed(() => describeWhen(props.modelValue))
const collapsed = computed(() => collapsedConditionSummary(props.modelValue))

function toggle(checked: boolean): void {
  emit('update:modelValue', checked ? createDefaultWhen() : null)
}

function patch(partial: Partial<When>): void {
  if (!props.modelValue) return
  emit('update:modelValue', { ...props.modelValue, ...partial })
}
</script>

<template>
  <div class="condition-root">
    <div class="condition-fold-row">
      <span class="condition-fold-label">执行条件</span>
      <StatusTag :tone="collapsed.tone">{{ collapsed.typeLabel }}</StatusTag>
      <span class="spacer" />
      <span class="hint">{{ collapsed.hint }}</span>
      <button
        class="icon-btn condition-fold-toggle"
        type="button"
        :aria-expanded="expanded"
        :aria-label="expanded ? '收起执行条件' : '展开执行条件'"
        :title="expanded ? '收起执行条件' : '展开执行条件'"
        @click="expanded = !expanded"
      >
        <SignalIcon :name="expanded ? 'chev-down' : 'chev-right'" :size="14" />
      </button>
    </div>

    <div v-if="expanded" class="condition-fold-body">
      <div class="row wrap condition-enable-row">
        <el-switch :model-value="enabled" size="small" @update:model-value="toggle(Boolean($event))" />
        <span class="small">启用执行条件</span>
        <span class="spacer" />
        <span class="hint">{{ enabled ? summary : '默认关闭：节点无条件直接执行' }}</span>
      </div>

      <template v-if="modelValue">
        <div class="condition-inline">
          <el-select
            :model-value="modelValue.mode"
            size="small"
            style="width: 176px"
            @update:model-value="patch({ mode: $event as 'require' | 'optional' })"
          >
            <el-option value="require" label="require 不满足则失败" />
            <el-option value="optional" label="optional 不满足则跳过" />
          </el-select>
          <el-input-number
            :model-value="modelValue.timeout_ms"
            size="small"
            :min="0"
            :max="600000"
            :step="500"
            controls-position="right"
            style="width: 160px"
            @update:model-value="patch({ timeout_ms: Number($event) || 0 })"
          >
            <template #prefix>超时</template>
          </el-input-number>
          <el-input-number
            :model-value="modelValue.poll_interval_ms"
            size="small"
            :min="50"
            :max="5000"
            :step="50"
            controls-position="right"
            style="width: 170px"
            @update:model-value="patch({ poll_interval_ms: Number($event) || 350 })"
          >
            <template #prefix>轮询</template>
          </el-input-number>
          <span class="hint">ms；timeout 0 = 只查一次 · 分组/取反嵌套 ≤4 层</span>
        </div>

        <ConditionNodeEditor
          root
          :node="modelValue.condition"
          @update:node="patch({ condition: $event })"
        />
      </template>
      <div v-else class="hint">
        启用后按条件决定跳过或失败；条件超时复用节点超时与重试，不重复开字段。
      </div>
    </div>
  </div>
</template>

<style scoped>
.condition-root {
  padding-top: 10px;
  border-top: 1px solid var(--line);
}

.condition-fold-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 32px;
  padding: 0 2px;
}

.condition-fold-label {
  color: var(--ink);
  font-size: 12px;
  font-weight: 650;
}

.condition-fold-toggle {
  width: 24px;
  height: 24px;
}

.condition-fold-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 6px;
  padding: 9px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--surface-2);
}

.condition-enable-row {
  min-height: 24px;
}
</style>