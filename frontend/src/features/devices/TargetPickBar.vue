<script setup lang="ts">
// 拾取弹窗底部的操作栏：按当前定位方式回填结果。
// - 元素模式：显示选中节点的定位方式（text / content_desc / resource_id）、index 与「用作步骤目标」；
// - 坐标模式：显示点击位置（设备坐标）与「使用坐标」。
// 状态与数据由 TargetPickerDialog 持有，这里只做展示、切换回填属性与 emit 结果。
import { computed, ref, watch } from 'vue'

import AppTabs from '@/components/AppTabs.vue'
import type { AppTabItem } from '@/components/appTabs'
import { PICK_ATTR_OPTIONS } from '@/lib/target'
import type { Target } from '@/types/api'

import {
  matchIndex,
  selectorsOf,
  targetForNode,
  valueOf,
  type InspectorTree,
  type SelectorBy,
} from './lib/hierarchy'

const props = withDefaults(
  defineProps<{
    pickMode: 'element' | 'point'
    tree: InspectorTree
    selectedKey?: string | null
    /** 已拾取的位置（设备坐标）；坐标模式没有它时「使用坐标」禁用。 */
    pickPoint?: { x: number; y: number } | null
    disabled?: boolean
  }>(),
  { selectedKey: null, pickPoint: null, disabled: false },
)

const emit = defineEmits<{
  'apply-element': [target: Target]
  'apply-point': []
}>()

const ATTR_LABEL = new Map<SelectorBy, string>(
  PICK_ATTR_OPTIONS.map((option) => [option.value, option.label]),
)

function attrLabel(by: SelectorBy): string {
  return ATTR_LABEL.get(by) ?? by
}

const selected = computed(
  () => props.tree.flat.find((item) => item.key === props.selectedKey) ?? null,
)
const selectors = computed(() => (selected.value ? selectorsOf(selected.value.node) : []))
const invisible = computed(() => (selected.value ? !selected.value.node.visible : false))

/** 当前回填属性；节点换了或原属性消失时回退到第一个可用选择器。 */
const attrBy = ref<SelectorBy | null>(null)
watch(
  selectors,
  (list) => {
    if (list.some((selector) => selector.by === attrBy.value)) return
    attrBy.value = list[0]?.by ?? null
  },
  { immediate: true },
)

const attrItems = computed<AppTabItem[]>(() => {
  const options: SelectorBy[] = PICK_ATTR_OPTIONS.map((option) => option.value)
  return options
    .filter((by) => selectors.value.some((selector) => selector.by === by))
    .map((by) => ({ key: by, label: attrLabel(by) }))
})

function setAttr(key: string): void {
  if (key !== 'text' && key !== 'content_desc' && key !== 'resource_id') return
  attrBy.value = key
}

const selectedValue = computed(() => {
  const item = selected.value
  const by = attrBy.value
  return item && by ? valueOf(item.node, by) : ''
})
const selectedIndex = computed(() => {
  const item = selected.value
  const by = attrBy.value
  return item && by ? matchIndex(props.tree, item.node, by, selectedValue.value) : 0
})

const canApplyElement = computed(
  () =>
    !props.disabled &&
    selected.value !== null &&
    !invisible.value &&
    selectors.value.length > 0 &&
    attrBy.value !== null,
)

/** 不能回填元素时的原因，直接跟在操作栏里（用 .hint，不新增警告盒子）。 */
const elementReason = computed(() => {
  if (props.disabled) return '当前不可拾取'
  if (!selected.value) return '在截图或右侧层级里选择节点'
  if (invisible.value) return '该节点不可见，不能用作步骤目标'
  if (selectors.value.length === 0) return '该节点没有 text / 内容描述 / 资源 ID，换一个节点'
  return ''
})

const canApplyPoint = computed(() => !props.disabled && props.pickPoint !== null)

function applyElement(): void {
  const item = selected.value
  const by = attrBy.value
  if (!item || !by || !canApplyElement.value) return
  emit('apply-element', targetForNode(props.tree, item.node, by))
}

function applyPoint(): void {
  if (!canApplyPoint.value) return
  emit('apply-point')
}
</script>

<template>
  <footer class="pick-bar">
    <template v-if="pickMode === 'point'">
      <span class="pick-bar-label">坐标</span>
      <strong class="pick-bar-value" :class="{ 'is-empty': !pickPoint }">
        {{ pickPoint ? `${pickPoint.x}, ${pickPoint.y}` : '未选择' }}
      </strong>
      <span class="hint">{{ pickPoint ? '设备坐标，回放时按当前屏幕比例换算' : '单击截图选位置' }}</span>
      <span class="spacer" />
      <el-button type="primary" size="small" :disabled="!canApplyPoint" @click="applyPoint">
        使用坐标
      </el-button>
    </template>

    <template v-else>
      <template v-if="selected">
        <span class="pick-bar-label">定位方式</span>
        <AppTabs
          v-if="attrItems.length > 1"
          :model-value="attrBy ?? ''"
          :items="attrItems"
          variant="segmented"
          aria-label="元素定位方式"
          @update:model-value="setAttr"
        />
        <span v-else class="pick-bar-value">{{ attrBy ? attrLabel(attrBy) : '—' }}</span>
        <code v-if="attrBy" class="pick-bar-code">{{ attrBy }} = {{ selectedValue }}</code>
        <span v-if="attrBy" class="hint">index {{ selectedIndex }}</span>
        <span v-if="elementReason" class="hint">{{ elementReason }}</span>
      </template>
      <span v-else class="hint">{{ elementReason }}</span>
      <span class="spacer" />
      <el-button type="primary" size="small" :disabled="!canApplyElement" @click="applyElement">
        用作步骤目标
      </el-button>
    </template>
  </footer>
</template>

<style scoped>
.pick-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  flex-wrap: wrap;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-2);
}

.pick-bar .spacer {
  flex: 1;
}

.pick-bar-label {
  flex: none;
  color: var(--muted);
  font-size: 11px;
  white-space: nowrap;
}

.pick-bar-value {
  color: var(--ink);
  font-family: var(--mono);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}

.pick-bar-value.is-empty {
  color: var(--muted-2);
  font-weight: 400;
}

.pick-bar-code {
  min-width: 0;
  max-width: 360px;
  overflow: hidden;
  padding: 1px 6px;
  border: 1px solid var(--line-soft);
  border-radius: 5px;
  background: var(--surface-3);
  color: var(--ink-2);
  font-family: var(--mono);
  font-size: 10.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
