<script setup lang="ts">
// 带「{{ }}」变量按钮的输入框：引用在输入框内显示为标签（名字 + ×），
// 普通文字保持普通文字；变量按钮固定在输入框最右侧。
// 不传 variables 时沿用上层 ScriptEditorPage 的变量上下文；传了则在本字段建立本地上下文。
import { computed, ref } from 'vue'

import { provideScriptVariables, useScriptVariables } from '@/composables/useScriptVariables'

import VariableChipInput from './VariableChipInput.vue'
import VariablePickerButton from './VariablePickerButton.vue'

const props = withDefaults(
  defineProps<{
    modelValue?: string
    /** 多行（textarea）：变量按钮放右上角。 */
    multiline?: boolean
    disabled?: boolean
    /** 显式提供可插入变量（运行参数弹窗/根变量表单用）。 */
    variables?: Record<string, string>
    /** 变量来源文案（根变量/脚本变量/可引用变量）。 */
    sourceLabel?: string
    placeholder?: string
    rows?: number
    size?: 'small' | 'default' | 'large'
    ariaLabel?: string
  }>(),
  {
    modelValue: '',
    multiline: false,
    disabled: false,
    variables: undefined,
    sourceLabel: '',
    placeholder: '',
    rows: 3,
    size: 'default',
    ariaLabel: '',
  },
)

const ambient = useScriptVariables()
const localVariables = computed<Record<string, string>>(() => props.variables ?? {})
if (props.variables !== undefined) {
  provideScriptVariables({
    variables: localVariables,
    used: computed(() => Object.keys(props.variables ?? {})),
    missing: computed<string[]>(() => []),
    addVariable: () => {},
    openSettings: () => {},
    showManage: false,
    label: props.sourceLabel || '可引用变量',
  })
}

const availableVariables = computed<Record<string, string>>(() =>
  props.variables !== undefined ? localVariables.value : (ambient?.variables.value ?? {}),
)
const sourceLabel = computed(
  () => props.sourceLabel || ambient?.label || (props.variables !== undefined ? '可引用变量' : '变量'),
)

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const chipInput = ref<InstanceType<typeof VariableChipInput> | null>(null)

function insert(name: string): void {
  chipInput.value?.insertVariable(name)
}
</script>

<template>
  <div class="variable-field" :class="{ 'is-multiline': multiline }">
    <VariableChipInput
      ref="chipInput"
      :model-value="modelValue"
      :multiline="multiline"
      :disabled="disabled"
      :placeholder="placeholder"
      :rows="rows"
      :size="size"
      :variables="availableVariables"
      :aria-label="ariaLabel || placeholder || `${sourceLabel}输入`"
      @update:model-value="emit('update:modelValue', $event)"
    />
    <div class="variable-field-picker">
      <VariablePickerButton :disabled="disabled" :placement="multiline ? 'top-end' : 'bottom-end'" @pick="insert" />
    </div>
  </div>
</template>

<style scoped>
.variable-field {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  width: 100%;
}

.variable-field-picker {
  position: absolute;
  z-index: 2;
  top: 50%;
  right: 4px;
  display: flex;
  align-items: center;
  transform: translateY(-50%);
}

.variable-field.is-multiline .variable-field-picker {
  top: 4px;
  transform: none;
}
</style>
