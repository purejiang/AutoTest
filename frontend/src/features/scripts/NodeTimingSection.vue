<script setup lang="ts">
// 节点「超时与停顿」分区：节点超时 + 执行前 / 执行后停顿。
// 只负责展示与收集改动；超时口径的推导在 lib/timeout.ts（与引擎保持一致）。
import { computed } from 'vue'

import { formatDuration, numberOrNull } from '@/lib/format'
import type { Retry, StepNode } from '@/types/api'
import HelpTip from '@/components/HelpTip.vue'
import Notice from '@/components/Notice.vue'

import { resolveRetry } from './lib/retry'
import {
  autoNodeTimeoutMs,
  waitDurationMs,
  waitTimeoutCut,
  worstCaseMs,
} from './lib/timeout'

const props = defineProps<{
  node: StepNode
  defaultTimeoutMs: number
  defaultDelayBeforeMs: number
  defaultDelayAfterMs: number
  /** 脚本默认重试：用于估算本节点最坏耗时。 */
  defaultRetry: Retry | null
}>()

const emit = defineEmits<{ change: [partial: Partial<StepNode>] }>()

const timingHelp = [
  '节点超时只覆盖单次动作（含解析目标、长按/滑动的时间），不含执行条件、前后停顿和重试间隔，暂停也不计时。',
  '执行条件有自己的 waiting 超时；重试会重新给一次完整的节点超时。',
  '节点超时留空时：wait 节点自动取「等待超时 + 2s」，手势节点取「手势时长 + 2s」，截图与子脚本按引擎下限抬升。',
].join('\n')

const timeoutHelp = '单次尝试的硬上限；留空时按动作类型自动抬升。显式设置小于动作时长会被引擎抬到下限。'

const autoTimeoutMs = computed(() => autoNodeTimeoutMs(props.node))
const hasWait = computed(() => waitDurationMs(props.node) !== null)
const timeoutPlaceholder = computed(() =>
  autoTimeoutMs.value !== null ? `自动 ${autoTimeoutMs.value} ms` : `默认 ${props.defaultTimeoutMs} ms`,
)
const cut = computed(() => waitTimeoutCut(props.node))

const worst = computed(() =>
  worstCaseMs({
    node: props.node,
    defaultTimeoutMs: props.defaultTimeoutMs,
    defaultRetry: resolveRetry(props.node.retry, props.defaultRetry).effective,
    defaultDelayBeforeMs: props.defaultDelayBeforeMs,
    defaultDelayAfterMs: props.defaultDelayAfterMs,
  }),
)
const worstText = computed(() => formatDuration(worst.value))

function delayPlaceholder(defaultValue: number): string {
  return `默认 ${defaultValue} ms`
}
</script>

<template>
  <section class="editor-section">
    <div class="editor-section-title">
      超时与停顿
      <HelpTip :text="timingHelp" />
    </div>
    <div class="form-grid">
      <el-form-item>
        <template #label>
          节点超时 (ms)
          <HelpTip :text="timeoutHelp" />
        </template>
        <el-input-number
          data-test="node-timeout"
          :model-value="node.timeout_ms ?? undefined"
          :min="100"
          :max="600000"
          :placeholder="timeoutPlaceholder"
          controls-position="right"
          style="width: 100%"
          @update:model-value="emit('change', { timeout_ms: numberOrNull($event) })"
        />
      </el-form-item>
      <el-form-item label="执行前停顿 (ms)">
        <el-input-number
          data-test="node-delay-before"
          :model-value="node.delay_before_ms || undefined"
          :min="0"
          :max="600000"
          :placeholder="delayPlaceholder(defaultDelayBeforeMs)"
          controls-position="right"
          style="width: 100%"
          @update:model-value="emit('change', { delay_before_ms: numberOrNull($event) ?? 0 })"
        />
      </el-form-item>
      <el-form-item label="执行后停顿 (ms)">
        <el-input-number
          data-test="node-delay-after"
          :model-value="node.delay_after_ms || undefined"
          :min="0"
          :max="600000"
          :placeholder="delayPlaceholder(defaultDelayAfterMs)"
          controls-position="right"
          style="width: 100%"
          @update:model-value="emit('change', { delay_after_ms: numberOrNull($event) ?? 0 })"
        />
      </el-form-item>
    </div>
    <Notice v-if="cut" severity="warning" variant="compact" style="margin-top: 8px">
      节点超时 {{ cut.node }}ms 小于等待超时 + 2s（{{ cut.needed }}ms），等待可能被提前截断；
      建议留空或调到 ≥ {{ cut.needed }}ms。
    </Notice>
    <div class="hint timing-estimate">
      <template v-if="hasWait">
        等待超时（{{ waitDurationMs(node) }}ms）是动作耗时，已包含在节点超时里。
      </template>
      超时只计单次动作，停顿/条件/重试间隔另计；本节点最坏约 {{ worstText }}（估算）。
    </div>
  </section>
</template>

<style scoped>
.timing-estimate {
  margin-top: 8px;
  line-height: 1.5;
}
</style>
