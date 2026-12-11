<script setup lang="ts">
// 元素定位编辑：by 下拉（6 个元素属性）+ 定位值 + 序号。
// 布局沿用 scripts.css 的 .target-row / .target-by / .target-value / .target-index，
// 由 ScriptEditorPage / ScriptsPage 引入 scripts.css；坐标定位见 CoordLocator.vue。
import { computed } from 'vue'

import VariableField from '@/components/VariableField.vue'
import { numberOrNull } from '@/lib/format'
import { TARGET_BY_OPTIONS } from '@/lib/target'
import type { Target, TargetBy } from '@/types/api'

type ElementBy = Exclude<TargetBy, 'point'>

const props = withDefaults(defineProps<{ value: Target; disabled?: boolean }>(), { disabled: false })
const emit = defineEmits<{ 'update:value': [target: Target] }>()

// 与 TargetEditor 的 PLACEHOLDERS 文案保持一致（坐标模式不出现在元素定位里）。
const PLACEHOLDERS: Record<ElementBy, string> = {
  text: '文本，例如：登录',
  text_contains: '包含的文本片段',
  resource_id: 'login_button（本地 ID），或 android:id/button1',
  content_desc: '内容描述',
  class_name: 'android.widget.Button',
  xpath: '//android.widget.Button[@text="登录"]',
}

const placeholder = computed(() => {
  const by = props.value.by
  return by === 'point' ? '' : PLACEHOLDERS[by]
})

// 改 by 后旧的定位值 / 序号不再有意义：value 置空、index 归 0，其余字段（如坐标）原样保留。
function changeBy(by: TargetBy): void {
  const { source_screen: _sourceScreen, ...rest } = props.value
  emit('update:value', { ...rest, by, value: '', index: 0 })
}

function changeValue(value: string): void {
  emit('update:value', { ...props.value, value, index: props.value.index ?? 0 })
}

function changeIndex(value: number | undefined): void {
  emit('update:value', {
    ...props.value,
    value: props.value.value ?? '',
    index: numberOrNull(value) ?? 0,
  })
}
</script>

<template>
  <div class="target-row">
    <el-select
      :model-value="value.by"
      class="target-by"
      size="small"
      :disabled="disabled"
      @update:model-value="changeBy($event as TargetBy)"
    >
      <el-option
        v-for="option in TARGET_BY_OPTIONS"
        :key="option.value"
        :value="option.value"
        :label="option.label"
      />
    </el-select>
    <VariableField
      :model-value="value.value ?? ''"
      class="target-value"
      size="small"
      :placeholder="placeholder"
      :disabled="disabled"
      @update:model-value="changeValue"
    />
    <el-input-number
      :model-value="value.index ?? 0"
      class="target-index"
      size="small"
      :min="0"
      :disabled="disabled"
      controls-position="right"
      @update:model-value="changeIndex"
    >
      <template #prefix>#</template>
    </el-input-number>
  </div>
</template>
