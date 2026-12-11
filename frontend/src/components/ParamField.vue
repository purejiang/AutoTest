<script setup lang="ts">
// 表单字段布局原语（跨 feature）：统一「标签 + HelpTip + 必填星号 + 控件 + 一行 hint」。
// 内部仍是 el-form-item（保留 Element Plus 的标签/间距语义），标签字号与必填样式只在这里定义。
import HelpTip from '@/components/HelpTip.vue'

withDefaults(
  defineProps<{
    /** 字段标签；为空时不渲染标签行。 */
    label?: string
    /** 标题旁长说明（HelpTip）。 */
    help?: string
    /** 控件下方一行说明（始终可见）；长文本请用 help。 */
    hint?: string
    required?: boolean
    /** 在 form-grid 两列里占满一行。 */
    full?: boolean
  }>(),
  { label: '', help: '', hint: '', required: false, full: false },
)
</script>

<template>
  <el-form-item :class="{ full }">
    <template v-if="label || help" #label>
      {{ label }}<em v-if="required" class="param-required" aria-hidden="true">*</em>
      <HelpTip v-if="help" :text="help" />
    </template>
    <div class="param-field">
      <slot />
      <span v-if="hint" class="hint param-hint">{{ hint }}</span>
      <slot name="hint" />
    </div>
  </el-form-item>
</template>

<style scoped>
.param-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
  min-width: 0;
}

.param-required {
  margin-left: 2px;
  color: var(--amber);
  font-style: normal;
}

.param-hint {
  margin: 0;
  line-height: 1.5;
}
</style>
