<script setup lang="ts">
// 数字输入原语（跨 feature）：复用 ParamField 的「标签 + 说明 + hint」布局，内层是 el-input-number。
// 清空语义由调用方决定：null/undefined 一律回退到 emptyValue ?? null，绝不悄悄变成 0。
import { computed } from 'vue'

import ParamField from '@/components/ParamField.vue'

const props = withDefaults(
  defineProps<{
    modelValue: number | null
    /** 字段标签；为空时不渲染标签行。 */
    label?: string
    /** 标题旁长说明（HelpTip）。 */
    help?: string
    /** 控件下方一行说明。 */
    hint?: string
    min?: number
    max?: number
    step?: number
    /** 输入框内前缀（如单位）。 */
    prefix?: string
    placeholder?: string
    required?: boolean
    disabled?: boolean
    /** 控件宽度，默认占满字段列。 */
    width?: string
    /** 清空输入时回退的值；null 表示上层收到 null。 */
    emptyValue?: number | null
  }>(),
  {
    label: '',
    help: '',
    hint: '',
    prefix: '',
    placeholder: '',
    required: false,
    disabled: false,
    width: '100%',
    emptyValue: null,
  },
)

const emit = defineEmits<{ 'update:modelValue': [value: number | null] }>()

const controlWidth = computed(() => props.width || '100%')

function onUpdate(value: number | null | undefined): void {
  const next = typeof value === 'number' && Number.isFinite(value) ? value : null
  emit('update:modelValue', next ?? props.emptyValue ?? null)
}
</script>

<template>
  <ParamField :label="label" :help="help" :hint="hint" :required="required">
    <el-input-number
      :model-value="modelValue"
      size="small"
      controls-position="right"
      :min="min"
      :max="max"
      :step="step"
      :placeholder="placeholder"
      :disabled="disabled"
      :style="{ width: controlWidth }"
      @update:model-value="onUpdate"
    >
      <template v-if="prefix" #prefix>{{ prefix }}</template>
    </el-input-number>
    <slot name="hint" />
  </ParamField>
</template>
