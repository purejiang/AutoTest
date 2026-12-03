<script setup lang="ts">
// 分区内的两列表单行：左侧 label + hint（+ 可选 meta 标签），右侧控件。
// 后端设置项用 SettingField（自带来源/默认值/↺ 重置）；本机偏好与只读行用本组件。
withDefaults(
  defineProps<{
    label: string
    hint?: string
    /** 控件列宽度（px）；默认与 SettingField 一致的 280。 */
    controlWidth?: number
  }>(),
  { hint: '', controlWidth: 280 },
)
</script>

<template>
  <div class="settings-row" :style="{ '--settings-control-w': `${controlWidth}px` }">
    <div class="settings-row-main">
      <div class="settings-row-label">
        <span class="settings-row-title">{{ label }}</span>
        <slot name="meta" />
      </div>
      <p v-if="hint" class="settings-row-hint">{{ hint }}</p>
      <slot name="below" />
    </div>
    <div class="settings-row-control">
      <slot />
    </div>
  </div>
</template>

<style scoped>
.settings-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) var(--settings-control-w, 280px);
  gap: 0 24px;
  align-items: start;
  padding: 10px 0;
  border-bottom: 1px solid var(--line-soft);
}

.settings-row:last-child {
  border-bottom: 0;
}

.settings-row-main {
  min-width: 0;
}

.settings-row-label {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  color: var(--ink);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.5;
}

.settings-row-hint {
  margin: 2px 0 0;
  color: var(--muted-2);
  font-size: 11px;
  line-height: 1.5;
}

.settings-row-control {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  min-width: 0;
}

/* 控件自然铺满 280px 列：输入框/选择器全宽，按钮组靠右。 */
.settings-row-control :deep(.el-input),
.settings-row-control :deep(.el-select),
.settings-row-control :deep(.el-input-number) {
  width: 100%;
  max-width: 100%;
}

.settings-row-control :deep(.el-switch) {
  flex: none;
}

@media (max-width: 720px) {
  .settings-row {
    grid-template-columns: 1fr;
    gap: 6px;
  }

  .settings-row-control {
    justify-content: flex-start;
  }
}
</style>