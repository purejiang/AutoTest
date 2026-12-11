<script setup lang="ts">
// 节点「失败处理」分区：失败流程摘要 → 重试 → 失败策略（重试用尽后）→ 失败截图。
// 顺序与引擎一致：先重试，再用尽后的 on_fail，最后决定是否留失败截图。
// 四个字段抽成共用组件，与脚本设置「失败处理默认值」保持同一套视觉与语义。
import { computed } from 'vue'

import type { Retry, StepNode } from '@/types/api'

import EditorSection from './EditorSection.vue'
import FailureFlowNote from './FailureFlowNote.vue'
import FailurePolicyField from './FailurePolicyField.vue'
import RetryField, { type RetryTestIds } from './RetryField.vue'
import ScreenshotOnFailField from './ScreenshotOnFailField.vue'
import { describeFailureFlow } from './lib/failure'
import { resolveRetry } from './lib/retry'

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

const NODE_RETRY_TEST_IDS: RetryTestIds = {
  switch: 'node-retry',
  count: 'retry-count',
  interval: 'retry-interval',
  restore: 'retry-restore',
}

const retryHelp =
  '只对可重试的动作异常生效：目标找不到、shell 退出码、子脚本失败。断言失败、条件不满足、' +
  '被停止、以及所有节点超时都不重试（动作可能已注入，重试会重复点击/滑动）。1 = 额外重试 1 次（最多执行 2 次）。'

const policyHelp =
  '跳转是高级动作：失败后跳到目标节点，重入会重置目标及之后节点的重试计数；一般保持中止/继续即可。'

const otherSteps = computed(() => props.steps.filter((step) => step.id !== props.node.id))

const retryState = computed(() => resolveRetry(props.node.retry, props.defaultRetry))
const onFailAction = computed(() => props.node.on_fail?.action ?? 'none')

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
</script>

<template>
  <EditorSection title="失败处理">
    <FailureFlowNote :summary="flow.summary" />
    <div class="form-grid">
      <RetryField
        class="full"
        mode="node"
        :value="node.retry"
        :fallback-retry="defaultRetry"
        :can-restore="node.retry !== null && defaultRetry !== null"
        :test-ids="NODE_RETRY_TEST_IDS"
        :help="retryHelp"
        @update:value="emit('change', { retry: $event })"
        @restore="emit('change', { retry: null })"
      />
      <FailurePolicyField
        class="full"
        :value="node.on_fail"
        :steps="otherSteps"
        allow-inherit
        allow-goto
        :default-action="defaultOnFail"
        :help="policyHelp"
        @update:value="emit('change', { on_fail: $event })"
      />
      <ScreenshotOnFailField
        class="full"
        :value="screenshotEffective"
        :blocked="!scriptScreenshotOnFail"
        label="失败时截图"
        test-id="node-screenshot"
        @update:value="emit('change', { screenshot_on_fail: Boolean($event) })"
      />
    </div>
    <div v-if="node.type === 'sub_script'" class="hint sub-script-failure-hint">
      作用于整段子脚本调用：重试会从子脚本第一步重跑；子脚本内部节点使用子脚本自己的失败策略。
    </div>
  </EditorSection>
</template>

<style scoped>
.sub-script-failure-hint {
  margin-top: 8px;
}
</style>
