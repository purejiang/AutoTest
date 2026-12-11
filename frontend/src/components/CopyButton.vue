<script setup lang="ts">
// 复制按钮（跨 feature）：图标按钮或图标 + 文字，复制结果由 useCopy 统一提示。
import { computed } from 'vue'

import SignalIcon from '@/components/SignalIcon.vue'
import { useCopy } from '@/composables/useCopy'

const props = withDefaults(
  defineProps<{
    /** 要复制到剪贴板的完整文本。 */
    value: string
    /** 悬停提示，默认「复制」；同时作为 aria-label 的兜底。 */
    title?: string
    /** 读屏文案；省略时与 title 一致。 */
    ariaLabel?: string
    /** 传入后按钮变成「图标 + 文字」模式。 */
    text?: string
    /** 紧凑尺寸（密集列表/表格行内）。 */
    size?: 'sm'
    /** 没有可复制的值时置灰（如未选中节点）。 */
    disabled?: boolean
  }>(),
  { title: '复制', ariaLabel: '', text: '', size: undefined, disabled: false },
)

const { copy } = useCopy()

/** aria-label 默认与 title 一致，避免读屏只念出「按钮」。 */
const label = computed(() => props.ariaLabel || props.title)

function onClick(): void {
  if (props.disabled) return
  void copy(props.value)
}
</script>

<template>
  <button
    type="button"
    class="icon-btn copy-btn"
    :class="{ 'copy-btn--text': text, 'copy-btn--sm': size === 'sm' }"
    :title="title"
    :aria-label="label"
    :disabled="disabled"
    @click="onClick"
  >
    <SignalIcon name="copy" :size="11" />
    <span v-if="text" class="copy-btn-text">{{ text }}</span>
  </button>
</template>

<style scoped>
/* 默认更淡（--muted-2），hover/focus 升到正文色；图标态固定 22×22，带文字时宽度自适应。 */
.copy-btn {
  width: 22px;
  height: 22px;
  color: var(--muted-2);
}

.copy-btn:hover,
.copy-btn:focus-visible {
  color: var(--ink);
}

.copy-btn:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.copy-btn:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}

.copy-btn--text {
  width: auto;
  gap: 4px;
  padding: 0 6px;
  font-size: 11px;
}

.copy-btn-text {
  white-space: nowrap;
}

.copy-btn--sm {
  width: 18px;
  height: 18px;
}

.copy-btn--text.copy-btn--sm {
  width: auto;
  height: 20px;
}
</style>
