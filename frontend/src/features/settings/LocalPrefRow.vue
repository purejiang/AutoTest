<script setup lang="ts">
// 「触控与同步」里的本机偏好行：标签/说明在左、开关在右，与 SettingField 的两列节奏一致。
// 这些开关只存 localStorage（usePersistentFlag），不写后端配置，所以不显示「默认值/来源」标签。
withDefaults(
  defineProps<{
    label: string
    hint?: string
    modelValue: boolean
    disabled?: boolean
  }>(),
  { hint: '', disabled: false },
)

const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()
</script>

<template>
  <div class="pref-row">
    <div class="pref-main">
      <div class="field-label">
        {{ label }}
        <span class="pref-kind">本机</span>
      </div>
      <div v-if="hint" class="hint pref-hint">{{ hint }}</div>
    </div>
    <el-switch
      :model-value="modelValue"
      :aria-label="label"
      size="small"
      :disabled="disabled"
      @update:model-value="emit('update:modelValue', $event)"
    />
  </div>
</template>

<style scoped>
.pref-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  padding: 9px 0;
  border-bottom: 1px solid var(--line-soft);
}

.pref-row:last-child {
  border-bottom: 0;
}

.pref-main {
  min-width: 0;
}

.field-label {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--ink);
  font-size: 12px;
  font-weight: 500;
}

.pref-kind {
  padding: 0 5px;
  border: 1px solid var(--line);
  border-radius: 999px;
  color: var(--muted-2);
  font-size: 10px;
  line-height: 15px;
}

.pref-hint {
  margin-top: 2px;
}
</style>