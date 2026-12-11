<script setup lang="ts">
// 目标编辑组件（唯一实现）：允许两种定位方式时，右上角显示「元素定位 / 坐标定位」切换；
// 只允许一种时（执行条件 / 等待元素 / 目标类断言）不显示切换，传 label 可保留字段标签行。点击 / 长按 / 手势起终点 /
// 输入可选目标 / 等待元素 / 断言 / 执行条件全部复用它。
// 具体字段见 ElementLocator / CoordLocator；定位方式纯逻辑在 lib/target.ts。
import { Aim } from '@element-plus/icons-vue'
import { computed, ref } from 'vue'

import TargetPickerDialog from '@/features/devices/TargetPickerDialog.vue'
import { locatorModeOf, withLocatorMode, type LocatorMode } from '@/lib/target'
import type { Target } from '@/types/api'

import CoordLocator from './CoordLocator.vue'
import ElementLocator from './ElementLocator.vue'
import LocatorModeSwitch from './LocatorModeSwitch.vue'

const props = withDefaults(
  defineProps<{
    value?: Target | null
    allowNull?: boolean
    /** 执行条件等只允许元素定位的场景传 false（不渲染切换头部）。 */
    allowPoint?: boolean
    disabled?: boolean
    /** 头部左侧文案；允许两种定位方式且未传时默认「定位方式」。 */
    label?: string
    /** 头部显示必填星号。 */
    required?: boolean
  }>(),
  { value: null, allowNull: false, allowPoint: true, disabled: false, required: false },
)

const emit = defineEmits<{ 'update:value': [target: Target | null] }>()

const enabled = computed(() => !props.allowNull || (props.value !== null && props.value !== undefined))
const target = computed<Target>(() => props.value ?? { by: 'text', value: '', index: 0 })
const headerLabel = computed(
  () => props.label ?? (props.allowPoint ? '定位方式' : ''),
)
const mode = computed<LocatorMode>(() => (props.allowPoint ? locatorModeOf(props.value) : 'element'))
const isPoint = computed(() => mode.value === 'point')

// 非坐标定位必须填值（后端 Target 校验：by=text/resource_id/... requires value），
// 提前在表单里提示，避免点保存才被拦。
const emptyValue = computed(
  () => enabled.value && !isPoint.value && !String(target.value.value ?? '').trim(),
)
const sourceHint = computed(() => {
  if (!isPoint.value) return ''
  const screen = target.value.source_screen
  if (!Array.isArray(screen) || screen.length !== 2) return ''
  const [width, height] = screen.map((value) => Number(value))
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return ''
  return `源设备 ${width}×${height}；换机回放按当前屏幕比例换算`
})

const pickerOpen = ref(false)
// 懒挂载：条件编辑器里可能有几十个 TargetEditor，没点过按钮就不挂弹窗（避免创建一堆闲置查询）。
const pickerMounted = ref(false)
const pickMode = computed<'element' | 'point'>(() => mode.value)

function openPicker(): void {
  pickerMounted.value = true
  pickerOpen.value = true
}

/** 从截图拾取的元素/坐标直接覆盖当前 Target（index 已按文档顺序算好）。 */
function onPicked(picked: Target): void {
  emit('update:value', picked)
  pickerOpen.value = false
}

function emitTarget(next: Target): void {
  emit('update:value', next)
}

function changeMode(next: LocatorMode): void {
  emitTarget(withLocatorMode(target.value, next))
}

function toggleEnabled(checked: boolean): void {
  emit('update:value', checked ? { by: 'text', value: '', index: 0 } : null)
}
</script>

<template>
  <div class="target-editor">
    <div v-if="headerLabel" class="target-head">
      <span class="target-head-label">
        {{ headerLabel }}<em v-if="required" class="target-required" aria-hidden="true">*</em>
      </span>
      <span class="spacer" />
      <LocatorModeSwitch
        v-if="allowPoint"
        :model-value="mode"
        :disabled="disabled"
        @update:model-value="changeMode"
      />
    </div>

    <div class="target-row target-editor-row">
      <el-switch
        v-if="allowNull"
        :model-value="enabled"
        size="small"
        :disabled="disabled"
        inline-prompt
        active-text="指定"
        inactive-text="空"
        @update:model-value="toggleEnabled(Boolean($event))"
      />
      <template v-if="enabled">
        <CoordLocator v-if="isPoint" :value="target" :disabled="disabled" @update:value="emitTarget" />
        <ElementLocator v-else :value="target" :disabled="disabled" @update:value="emitTarget" />
        <el-button
          class="target-pick"
          size="small"
          :icon="Aim"
          :disabled="disabled"
          title="从当前屏幕截图里选择坐标或元素"
          @click="openPicker"
        >
          从截图选择
        </el-button>
      </template>
      <span v-else class="hint">未指定目标（可为空）</span>
    </div>

    <div v-if="sourceHint" class="hint target-source-hint">{{ sourceHint }}</div>
    <div v-if="emptyValue" class="hint target-empty">
      定位值不能为空：保存会被校验拦截（填上目标值，或把定位方式改成坐标定位）
    </div>
    <div v-else-if="!isPoint && target.by === 'resource_id'" class="hint target-rid-hint">
      resource_id 只保存本地 ID，忽略宿主包前缀（适配同一 SDK 不同宿主包）。
    </div>
  </div>

  <TargetPickerDialog
    v-if="pickerMounted"
    :open="pickerOpen"
    :pick-mode="pickMode"
    @close="pickerOpen = false"
    @pick="onPicked"
  />
</template>

<style scoped>
.target-editor {
  display: flex;
  flex-direction: column;
  width: 100%;
  min-width: 0;
}

/* 头部：左侧标签（弱化），右侧定位方式切换（主操作）。 */
.target-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 24px;
  margin-bottom: 4px;
}

.target-head-label {
  color: var(--muted);
  font-size: 11px;
  line-height: 1.3;
}

.target-required {
  margin-left: 2px;
  color: var(--amber);
  font-style: normal;
}

.target-editor-row {
  align-items: center;
}

/* 具体定位字段占满剩余宽度（字段自身是 .target-row）。 */
.target-editor-row > .target-row {
  flex: 1;
  min-width: 0;
}

.target-pick {
  flex: none;
}

.target-empty {
  margin-top: 4px;
  color: var(--amber);
}

.target-source-hint {
  margin-top: 4px;
  color: var(--muted-2);
}

.target-rid-hint {
  margin-top: 4px;
  color: var(--muted-2);
}
</style>
