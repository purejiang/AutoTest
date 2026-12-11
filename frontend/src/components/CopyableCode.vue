<script setup lang="ts">
// 可复制的内联代码（跨 feature）：显示可截断文本，鼠标悬停/键盘聚焦才露出复制按钮。
import CopyButton from '@/components/CopyButton.vue'

withDefaults(
  defineProps<{
    /** 复制到剪贴板的完整值。 */
    value: string
    /** 展示文本（如截断后的 ID）；省略时直接用 value。 */
    display?: string
    /** 等宽字体；ID、选择器、路径默认开启。 */
    mono?: boolean
    /** 常显复制按钮（详情页或独立行内）。 */
    alwaysShowButton?: boolean
  }>(),
  { display: '', mono: true, alwaysShowButton: false },
)
</script>

<template>
  <span class="copyable-code">
    <code class="copyable-code-text" :class="{ mono }" :title="value">{{ display || value }}</code>
    <CopyButton
      class="copyable-code-btn"
      :class="{ 'always-show': alwaysShowButton }"
      :value="value"
    />
  </span>
</template>

<style scoped>
.copyable-code {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  max-width: 100%;
}

/* 单行省略：完整值留在 title 上，复制走 CopyButton 的完整 value。 */
.copyable-code-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.copyable-code-btn {
  opacity: 0;
  transition: opacity var(--d1) var(--ease-out);
}

.copyable-code:hover .copyable-code-btn,
.copyable-code:focus-within .copyable-code-btn,
.copyable-code-btn.always-show {
  opacity: 1;
}
</style>
