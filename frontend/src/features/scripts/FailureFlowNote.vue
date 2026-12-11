<script setup lang="ts">
// 失败流程摘要（单行）：重试 → 重试用尽后的策略 → 失败截图。
// 节点与脚本设置共用，保证两处文案/视觉一致。
defineProps<{ summary: string }>()
</script>

<template>
  <div class="failure-flow" role="note" :title="summary">
    <span class="failure-flow-arrow" aria-hidden="true">↳</span>
    <span>{{ summary }}</span>
  </div>
</template>
