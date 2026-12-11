<script setup lang="ts">
// 节点「失败处理」分区：失败流程摘要 → 重试 → 失败策略（重试用尽后）→ 失败截图。
// 顺序与引擎一致：先重试，再用尽后的 on_fail，最后决定是否留失败截图。
import { computed } from 'vue'

import { numberOrNull } from '@/lib/format'
import type { OnFail, Retry, StepNode } from '@/types/api'
import HelpTip from '@/components/HelpTip.vue'
import StatusTag from '@/components/StatusTag.vue'

import EditorSection from './EditorSection.vue'
import { describeFailureFlow } from './lib/failure'
import { editRetry, resolveRetry, toggleRetry } from './lib/retry'

const props = withDefaults(
  defineProps<{
    node: StepNode
    steps: StepNode[]
    defaultOnFail: 'abort' | 'continue'
    defaultRetry: Retry | null
    /** 脚本设置里的失败截图主开关；关闭时节点开关不生效。 */
    scriptScreenshotOnFail: boolean
  }>(),
  { scriptScreenshotOnFail: true },
)

const emit = defineEmits<{ change: [partial: Partial<StepNode>] }>()

const otherSteps = computed(() => props.steps.filter((step) => step.id !== props.node.id))

const retryHelp =
  '只对可重试的动作异常生效：目标找不到、shell 退出码、子脚本失败。断言失败、条件不满足、' +
  '被停止、以及所有节点超时都不重试（动作可能已注入，重试会重复点击/滑动）。1 = 额外重试 1 次（最多执行 2 次）。'

const retryState = computed(() => resolveRetry(props.node.retry, props.defaultRetry))
const retryHint = computed(() => {
  if (retryState.value.mode === 'inherit') {
    return '继承本脚本默认；改次数/间隔即自定义。'
  }
  if (retryState.value.mode === 'custom' && props.defaultRetry) return '优先于脚本默认。'
  if (retryState.value.mode === 'off' && retryState.value.overridden && props.defaultRetry) {
    return '已显式关闭。'
  }
  return ''
})

const onFailAction = computed(() => props.node.on_fail?.action ?? 'none')

const onFailOptions = computed(() => {
  const inherited = props.defaultOnFail === 'abort' ? '中止整个运行' : '继续下一步'
  return [
    { value: 'none', label: `继承脚本默认（${inherited}）` },
    { value: 'abort', label: 'abort（中止整个运行）' },
    { value: 'continue', label: 'continue（继续下一步）' },
    ...(otherSteps.value.length > 0 || onFailAction.value === 'goto'
      ? [{ value: 'goto', label: 'goto（跳转到节点，高级）' }]
      : []),
  ]
})

const gotoStep = computed(
  () => otherSteps.value.find((step) => step.id === props.node.on_fail?.target_id) ?? null,
)
const gotoIndex = computed(() =>
  gotoStep.value ? props.steps.findIndex((step) => step.id === gotoStep.value?.id) + 1 : 0,
)
const gotoLabel = computed(() =>
  gotoStep.value ? `步骤 ${gotoIndex.value} · ${gotoStep.value.name || gotoStep.value.type}` : null,
)

const screenshotEffective = computed(() => props.node.screenshot_on_fail && props.scriptScreenshotOnFail)

const flow = computed(() =>
  describeFailureFlow({
    retry: retryState.value.effective,
    retryInherited: retryState.value.mode === 'inherit',
    onFail: onFailAction.value === 'none' ? props.defaultOnFail : onFailAction.value,
    onFailInherited: onFailAction.value === 'none',
    gotoLabel: gotoLabel.value,
    screenshot: screenshotEffective.value,
    screenshotBlocked: !props.scriptScreenshotOnFail,
  }),
)

function setRetryEnabled(enabled: boolean): void {
  emit('change', { retry: toggleRetry(enabled, props.node.retry, props.defaultRetry) })
}

function setRetryCount(value: number | null | undefined): void {
  emit('change', {
    retry: editRetry('count', numberOrNull(value) ?? 0, props.node.retry, props.defaultRetry),
  })
}

function setRetryInterval(value: number | null | undefined): void {
  emit('change', {
    retry: editRetry('interval_ms', numberOrNull(value) ?? 0, props.node.retry, props.defaultRetry),
  })
}

function restoreRetry(): void {
  emit('change', { retry: null })
}

function setOnFail(value: string): void {
  if (value === 'none') {
    emit('change', { on_fail: null })
  } else if (value === 'goto') {
    const fallback: OnFail = { action: 'goto', target_id: otherSteps.value[0]?.id ?? '' }
    emit('change', { on_fail: fallback })
  } else {
    emit('change', { on_fail: { action: value as 'abort' | 'continue' } })
  }
}
</script>

<template>
  <EditorSection title="失败处理">
    <div class="failure-flow" role="note" :title="flow.summary">
      <span class="failure-flow-arrow" aria-hidden="true">↳</span>
      <span>{{ flow.summary }}</span>
    </div>
    <div class="form-grid">
      <el-form-item class="full">
        <template #label>
          重试
          <HelpTip :text="retryHelp" />
        </template>
        <div class="retry-row">
          <el-switch
            data-test="node-retry"
            :model-value="retryState.enabled"
            size="small"
            aria-label="启用/关闭节点重试"
            @update:model-value="setRetryEnabled(Boolean($event))"
          />
          <template v-if="retryState.enabled">
            <el-input-number
              data-test="retry-count"
              :model-value="retryState.effective?.count ?? 1"
              size="small"
              :min="0"
              :max="20"
              controls-position="right"
              style="width: 108px"
              @update:model-value="setRetryCount"
            >
              <template #prefix>次数</template>
            </el-input-number>
            <el-input-number
              data-test="retry-interval"
              :model-value="retryState.effective?.interval_ms ?? 1000"
              size="small"
              :min="0"
              :max="60000"
              controls-position="right"
              style="width: 136px"
              @update:model-value="setRetryInterval"
            >
              <template #prefix>间隔</template>
            </el-input-number>
          </template>
          <StatusTag v-if="retryState.mode === 'inherit'" tone="gray">继承脚本默认</StatusTag>
          <StatusTag v-else-if="retryState.mode === 'custom'" tone="blue">自定义</StatusTag>
          <StatusTag v-else-if="retryState.overridden && defaultRetry" tone="gray"
            >已覆盖：不重试</StatusTag
          >
          <span v-else class="hint">不重试</span>
          <el-button
            v-if="node.retry !== null && defaultRetry"
            data-test="retry-restore"
            text
            size="small"
            @click="restoreRetry"
            >恢复继承</el-button
          >
        </div>
        <div v-if="retryHint" class="hint" style="margin-top: 4px">{{ retryHint }}</div>
        <div v-if="retryState.enabled" class="hint" style="margin-top: 2px">
          额外次数，1 = 最多 2 次；断言失败与节点超时不重试。
        </div>
      </el-form-item>
      <el-form-item class="full">
        <template #label>
          失败策略（重试用尽后）
          <HelpTip
            text="跳转是高级动作：失败后跳到目标节点，重入会重置目标及之后节点的重试计数；一般保持中止/继续即可。"
          />
        </template>
        <div class="row wrap">
          <el-select
            data-test="on-fail"
            :model-value="onFailAction"
            style="width: 220px"
            @update:model-value="setOnFail($event)"
          >
            <el-option
              v-for="option in onFailOptions"
              :key="option.value"
              :value="option.value"
              :label="option.label"
            />
          </el-select>
          <el-select
            v-if="onFailAction === 'goto' && otherSteps.length > 0"
            data-test="goto-target"
            :model-value="node.on_fail?.target_id ?? ''"
            placeholder="选择跳转目标节点"
            style="width: 220px"
            @update:model-value="emit('change', { on_fail: { action: 'goto', target_id: $event } })"
          >
            <el-option
              v-for="step in otherSteps"
              :key="step.id"
              :value="step.id"
              :label="`步骤 ${steps.findIndex((item) => item.id === step.id) + 1} · ${step.name || step.type}`"
            />
          </el-select>
        </div>
        <div v-if="onFailAction === 'goto'" class="hint" style="margin-top: 4px">
          失败后跳到目标节点；重入会重置后续重试计数。
        </div>
        <div v-if="node.type === 'sub_script'" class="hint" style="margin-top: 4px">
          作用于整段子脚本调用：重试会从子脚本第一步重跑；子脚本内部节点使用子脚本自己的失败策略。
        </div>
      </el-form-item>
      <el-form-item label="失败时截图" class="full">
        <div class="row wrap">
          <el-switch
            data-test="node-screenshot"
            :model-value="screenshotEffective"
            :disabled="!scriptScreenshotOnFail"
            size="small"
            aria-label="失败时是否截图"
            @update:model-value="emit('change', { screenshot_on_fail: Boolean($event) })"
          />
          <span v-if="!scriptScreenshotOnFail" class="hint"> 脚本已关闭失败截图，此开关不生效。 </span>
          <span v-else class="hint">{{ screenshotEffective ? '失败时保存截图' : '该节点不截图' }}</span>
        </div>
      </el-form-item>
    </div>
  </EditorSection>
</template>
