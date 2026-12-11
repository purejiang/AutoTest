<script setup lang="ts">
// 重试字段（节点 / 脚本默认共用）：开关 + 次数 + 间隔 + 状态 + 恢复继承。
// 节点模式：value=null 继承脚本默认、{count:0} 显式关闭、count>0 自定义；
// 脚本模式：value=null 不重试、count>0 默认开启。
import { computed } from 'vue'

import { numberOrNull } from '@/lib/format'
import type { Retry } from '@/types/api'
import ParamField from '@/components/ParamField.vue'

import { editRetry, resolveRetry, toggleRetry } from './lib/retry'

export interface RetryTestIds {
  switch: string
  count?: string
  interval?: string
  restore?: string
}

const props = withDefaults(
  defineProps<{
    value: Retry | null
    /** 节点模式：脚本默认重试，用于继承/恢复；脚本模式传 null。 */
    fallbackRetry?: Retry | null
    mode?: 'node' | 'script'
    canRestore?: boolean
    testIds: RetryTestIds
    /** 标题旁长说明。 */
    help?: string
    /** 控件下方一行说明；脚本模式默认「节点未单独配置时继承此值」。 */
    hint?: string
    label?: string
  }>(),
  {
    fallbackRetry: null,
    mode: 'node',
    canRestore: false,
    help: '',
    hint: '',
    label: '重试',
  },
)

const emit = defineEmits<{
  'update:value': [retry: Retry | null]
  restore: []
}>()

const nodeState = computed(() => resolveRetry(props.value, props.fallbackRetry))
const enabled = computed(() =>
  props.mode === 'script' ? Boolean(props.value && props.value.count > 0) : nodeState.value.enabled,
)
const effective = computed<Retry | null>(() => {
  if (props.mode === 'script') return props.value && props.value.count > 0 ? props.value : null
  return nodeState.value.effective
})
const stateText = computed(() => {
  if (props.mode === 'script') return ''
  const state = nodeState.value
  if (state.mode === 'inherit') return '继承脚本默认'
  if (state.mode === 'custom') return props.fallbackRetry ? '自定义（优先于脚本默认）' : '自定义'
  return state.overridden ? '已覆盖：不重试' : '不重试'
})
const hintText = computed(
  () =>
    props.hint ||
    (props.mode === 'script'
      ? '节点未单独配置时继承此值。'
      : '额外次数，1 = 最多 2 次；断言失败与节点超时不重试。'),
)

function setEnabled(next: boolean): void {
  if (props.mode === 'script') {
    emit('update:value', next ? { count: 1, interval_ms: 1000 } : null)
    return
  }
  emit('update:value', toggleRetry(next, props.value, props.fallbackRetry))
}

function setCount(value: number | null | undefined): void {
  emit(
    'update:value',
    editRetry(
      'count',
      numberOrNull(value) ?? 0,
      props.value,
      props.mode === 'script' ? null : props.fallbackRetry,
    ),
  )
}

function setInterval(value: number | null | undefined): void {
  emit(
    'update:value',
    editRetry(
      'interval_ms',
      numberOrNull(value) ?? 0,
      props.value,
      props.mode === 'script' ? null : props.fallbackRetry,
    ),
  )
}
</script>

<template>
  <ParamField :label="label" :help="help" :hint="hintText" full>
    <div class="retry-row">
      <el-switch
        :data-test="testIds.switch"
        :model-value="enabled"
        size="small"
        :aria-label="mode === 'script' ? '启用/关闭脚本默认重试' : '启用/关闭节点重试'"
        @update:model-value="setEnabled(Boolean($event))"
      />
      <template v-if="effective">
        <el-input-number
          :data-test="testIds.count"
          :model-value="effective.count"
          size="small"
          :min="0"
          :max="20"
          controls-position="right"
          style="width: 96px"
          @update:model-value="setCount"
        >
          <template #prefix>次数</template>
        </el-input-number>
        <el-input-number
          :data-test="testIds.interval"
          :model-value="effective.interval_ms"
          size="small"
          :min="0"
          :max="60000"
          controls-position="right"
          style="width: 120px"
          @update:model-value="setInterval"
        >
          <template #prefix>间隔</template>
        </el-input-number>
      </template>
      <span v-if="stateText" class="retry-state">{{ stateText }}</span>
      <el-button
        v-if="canRestore && mode === 'node'"
        :data-test="testIds.restore"
        text
        size="small"
        @click="emit('restore')"
        >恢复继承</el-button
      >
    </div>
  </ParamField>
</template>

<style scoped>
.retry-state {
  color: var(--muted-2);
  font-size: 11px;
  white-space: nowrap;
}
</style>
