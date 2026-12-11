<script setup lang="ts">
// 失败策略（重试用尽后）：节点可「继承脚本默认 / abort / continue / goto」，
// 脚本默认只有 abort / continue；goto 目标下拉显示「步骤 N · 名称」。
import { computed } from 'vue'

import type { OnFail, StepNode } from '@/types/api'
import ParamField from '@/components/ParamField.vue'

import { FAILURE_ACTION_OPTIONS } from './lib/options'

const props = withDefaults(
  defineProps<{
    value: OnFail | null
    steps?: StepNode[]
    allowInherit?: boolean
    allowGoto?: boolean
    /** allowInherit 时用于「继承脚本默认（当前值）」文案。 */
    defaultAction?: 'abort' | 'continue'
    help?: string
    label?: string
  }>(),
  {
    steps: () => [],
    allowInherit: false,
    allowGoto: false,
    defaultAction: 'abort',
    help: '',
    label: '失败策略（重试用尽后）',
  },
)

const emit = defineEmits<{ 'update:value': [onFail: OnFail | null] }>()

const otherSteps = computed(() => props.steps)

const action = computed(() => props.value?.action ?? 'none')

const options = computed(() => {
  const items: Array<{ value: string; label: string }> = []
  if (props.allowInherit) {
    const inherited = props.defaultAction === 'abort' ? '中止整个运行' : '继续下一步'
    items.push({ value: 'none', label: `继承脚本默认（${inherited}）` })
  }
  items.push(
    ...FAILURE_ACTION_OPTIONS.filter((item) => props.allowGoto || item.value !== 'goto'),
  )
  return items
})

const gotoLabel = (step: StepNode): string =>
  `步骤 ${props.steps.findIndex((item) => item.id === step.id) + 1} · ${step.name || step.type}`

function setAction(value: string): void {
  if (value === 'none') {
    emit('update:value', null)
    return
  }
  if (value === 'goto') {
    emit('update:value', { action: 'goto', target_id: otherSteps.value[0]?.id ?? '' })
    return
  }
  emit('update:value', { action: value as 'abort' | 'continue' })
}

function setGotoTarget(targetId: string): void {
  emit('update:value', { action: 'goto', target_id: targetId })
}
</script>

<template>
  <ParamField :label="label" :help="help" full>
    <div class="row wrap">
      <el-select
        data-test="on-fail"
        :model-value="action"
        style="width: 220px"
        @update:model-value="setAction($event)"
      >
        <el-option
          v-for="option in options"
          :key="option.value"
          :value="option.value"
          :label="option.label"
        />
      </el-select>
      <el-select
        v-if="action === 'goto' && otherSteps.length > 0"
        data-test="goto-target"
        :model-value="value?.target_id ?? ''"
        placeholder="选择跳转目标节点"
        style="width: 240px"
        @update:model-value="setGotoTarget($event)"
      >
        <el-option
          v-for="step in otherSteps"
          :key="step.id"
          :value="step.id"
          :label="gotoLabel(step)"
        />
      </el-select>
    </div>
    <span v-if="action === 'goto'" class="hint">失败后跳到目标节点；重入会重置后续重试计数。</span>
  </ParamField>
</template>
