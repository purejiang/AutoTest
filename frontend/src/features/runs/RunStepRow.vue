<script setup lang="ts">
// 运行监控单行：序号 | 类型标签 | 名称/位置信息/错误 | 右侧状态或运行中耗时+loading。
import { computed } from 'vue'

import type { LiveStepRow } from '@/lib/runSteps'
import { NODE_TYPE_META } from '@/lib/nodeTypes'
import { stepFailureOwnedByChild } from '@/lib/format'
import StatusTag from '@/components/StatusTag.vue'
import TreeGuides from '@/components/TreeGuides.vue'

type Tone = 'blue' | 'green' | 'amber' | 'red' | 'violet' | 'cyan' | 'gray'

const props = defineProps<{
  row: LiveStepRow
  info?: string
  status: { label: string; tone: Tone }
  current?: boolean
  running?: boolean
  elapsedText?: string
}>()

const meta = computed(() => {
  const known = NODE_TYPE_META[props.row.type as keyof typeof NODE_TYPE_META]
  return (
    known ?? { label: props.row.type || '未知', tone: 'gray' as Tone, icon: '', subtitle: props.row.type }
  )
})
</script>

<template>
  <div
    :class="['run-step-row', { current: props.current, 'sub-node': props.row.depth > 0 }]"
    :style="{ paddingLeft: `${props.row.depth * 16 + 5}px` }"
    :aria-current="props.current ? 'true' : undefined"
  >
    <TreeGuides :depth="props.row.depth" :extend="12" />
    <span class="step-index">{{ props.row.address }}</span>
    <StatusTag class="step-type-tag" :tone="meta.tone" :title="props.row.type">
      {{ meta.label }}
    </StatusTag>
    <span class="step-body">
      <span class="step-name">
        {{ props.row.name }}
        <span v-if="props.row.depth" class="sub-script-name">{{ props.row.subScriptName || '子脚本' }}</span>
        <span
          v-if="(props.row.result?.attempts ?? 1) > 1"
          class="retry-chip"
          :title="`共执行 ${props.row.result?.attempts} 次（首轮 + 重试 ${(props.row.result?.attempts ?? 1) - 1} 次）`"
        >
          重试 {{ (props.row.result?.attempts ?? 1) - 1 }} 次
        </span>
      </span>
      <span v-if="props.info" class="step-info" :title="props.info">{{ props.info }}</span>
      <span
        v-if="props.row.result?.error?.message"
        class="inline-error step-error"
        :title="props.row.result.error.message"
      >
        {{
          stepFailureOwnedByChild(props.row.result)
            ? '子脚本失败（见内部节点）'
            : props.row.result.error.message
        }}
      </span>
    </span>
    <span class="step-right">
      <template v-if="props.running">
        <span class="mono step-elapsed">{{ props.elapsedText || '—' }}</span>
        <span class="step-spinner" aria-label="运行中" />
      </template>
      <template v-else>
        <StatusTag
          v-if="props.row.result?.error?.handled"
          tone="amber"
          title="该节点失败后按 on_fail 策略继续执行"
          >已忽略</StatusTag
        >
        <StatusTag :tone="props.status.tone">{{ props.status.label }}</StatusTag>
      </template>
    </span>
  </div>
</template>

<style scoped>
.run-step-row {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 7px 5px;
  border-bottom: 1px solid var(--line-soft);
}

.run-step-row:last-child {
  border-bottom: 0;
}

.run-step-row.current {
  border-radius: 5px;
  background: var(--accent-soft);
}

.step-index {
  flex: none;
  width: 48px;
  padding-top: 1px;
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 9.5px;
  text-align: right;
}

.step-type-tag {
  flex: none;
  margin-top: 1px;
  white-space: nowrap;
}

.step-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.step-name {
  overflow: hidden;
  color: var(--ink);
  font-size: 11.5px;
  font-weight: 550;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.retry-chip {
  flex: none;
  margin-left: 4px;
  padding: 0 4px;
  border-radius: 4px;
  background: var(--amber-soft);
  color: var(--amber);
  font-size: 9.5px;
  font-weight: 600;
  white-space: nowrap;
}

.sub-script-name {
  margin-left: 4px;
  padding: 0 5px;
  border-radius: 4px;
  background: var(--surface-2);
  color: var(--muted);
  font-size: 10px;
  font-weight: 500;
}

.step-info {
  overflow: hidden;
  color: var(--muted-2);
  font-size: 9.5px;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.step-error {
  overflow: hidden;
  font-size: 9.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.step-right {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
  margin-top: 1px;
}

.step-elapsed {
  color: var(--muted);
  font-size: 9.5px;
  font-variant-numeric: tabular-nums;
}

.step-spinner {
  width: 12px;
  height: 12px;
  flex: none;
  border: 2px solid var(--line);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: step-spin 0.8s linear infinite;
}

@keyframes step-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
