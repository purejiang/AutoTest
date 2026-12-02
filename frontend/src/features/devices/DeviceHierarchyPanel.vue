<script setup lang="ts">
// 镜像卡片内的层级结构面板：搜索/深度/只看可点击/选中详情/复制选择器/原始 XML。
// 与 MirrorOverlay 共用 InspectorTree 和 selectedKey；只读，不注入输入。
import { Refresh, Close } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import { computed, nextTick, ref, watch } from 'vue'

import type { InspectorNode, InspectorTree } from './lib/hierarchy'
import { labelOf, nodesWithinDepth, shortClass } from './lib/hierarchy'
import { canonicalResourceId } from './lib/resourceId'
import TreeGuides from '@/components/TreeGuides.vue'

const props = withDefaults(
  defineProps<{
    tree: InspectorTree
    selectedKey?: string | null
    depth?: number
    onlyClickable?: boolean
    loading?: boolean
    error?: string | null
    rawXml?: string | null
    maxVisible?: number
    /** 作为右侧抽屉内容时填满容器、去掉自身定位。 */
    embedded?: boolean
  }>(),
  {
    selectedKey: null,
    depth: 3,
    onlyClickable: false,
    loading: false,
    error: null,
    rawXml: null,
    maxVisible: 3000,
    embedded: false,
  },
)

const emit = defineEmits<{
  'update:selectedKey': [key: string | null]
  'update:depth': [depth: number]
  'update:onlyClickable': [value: boolean]
  hover: [key: string | null]
  refresh: []
  close: []
}>()

const search = ref('')
const rowsRef = ref<HTMLElement | null>(null)
const maxDepth = computed(() => Math.max(0, props.tree.maxDepth))
const currentDepth = computed(() => Math.min(props.depth, maxDepth.value))

const rows = computed<InspectorNode[]>(() => {
  const keyword = search.value.trim().toLowerCase()
  const base = nodesWithinDepth(props.tree, currentDepth.value)
  return base
    .filter((item) => item.node.visible !== false)
    .filter((item) => !props.onlyClickable || item.node.clickable)
    .filter((item) => {
      if (!keyword) return true
      const node = item.node
      return [item.key, node.class_name, node.text, node.content_desc, node.resource_id, node.package]
        .join(' ')
        .toLowerCase()
        .includes(keyword)
    })
    .slice(0, props.maxVisible)
})

const selected = computed<InspectorNode | null>(
  () => props.tree.flat.find((item) => item.key === props.selectedKey) ?? null,
)

// 从镜像/外部选中节点时，把层级行滚到可见区域（行内点击本来就可见，多滚一次无副作用）。
watch(
  () => props.selectedKey,
  async (key) => {
    if (!key) return
    // 搜索词把选中节点过滤掉时先清空搜索，保证点镜像后一定能看到对应行。
    if (search.value && !rows.value.some((row) => row.key === key)) search.value = ''
    await nextTick()
    rowsRef.value
      ?.querySelector<HTMLElement>('.hierarchy-row.selected')
      ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  },
  { flush: 'post' },
)

function selectorRows(): Array<{ by: 'text' | 'content_desc' | 'resource_id'; value: string; full: string }> {
  const node = selected.value?.node
  if (!node) return []
  const fields: Array<['text' | 'content_desc' | 'resource_id', string | undefined]> = [
    ['text', node.text],
    ['content_desc', node.content_desc],
    ['resource_id', node.resource_id],
  ]
  return fields
    .map(([by, value]) => ({
      by,
      value: by === 'resource_id' ? canonicalResourceId(value) : String(value ?? '').trim(),
    }))
    .filter((item) => item.value)
    .map((item) => ({ ...item, full: `${item.by}=${item.value}` }))
}

async function copyText(value: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(value)
    ElMessage.success('已复制选择器')
  } catch {
    ElMessage.warning('浏览器不允许写剪贴板，请手动选择复制')
  }
}

function select(item: InspectorNode): void {
  emit('update:selectedKey', item.key)
}

function rowIndent(item: InspectorNode): string {
  return `${Math.min(item.depth, 12) * 11 + 4}px`
}
</script>

<template>
  <aside class="hierarchy-panel" :class="{ 'is-embedded': props.embedded }" aria-label="层级结构">
    <div class="hierarchy-head">
      <strong>层级</strong>
      <span class="count-pill">{{ props.tree.nodeCount }}</span>
      <span class="spacer" />
      <el-tooltip content="刷新层级" placement="bottom">
        <el-button size="small" :icon="Refresh" circle :loading="props.loading" @click="emit('refresh')" />
      </el-tooltip>
      <el-button size="small" :icon="Close" text circle title="关闭层级" @click="emit('close')" />
    </div>

    <el-input v-model="search" size="small" placeholder="搜索 text / id / class" clearable />

    <div class="hierarchy-filters">
      <label class="depth-field">
        <span>深度 {{ currentDepth }}</span>
        <input
          type="range"
          min="0"
          :max="maxDepth"
          :value="currentDepth"
          :disabled="maxDepth <= 0"
          @input="emit('update:depth', Number(($event.target as HTMLInputElement).value))"
        />
      </label>
      <el-checkbox
        :model-value="props.onlyClickable"
        size="small"
        @update:model-value="emit('update:onlyClickable', Boolean($event))"
      >
        只看可点击
      </el-checkbox>
    </div>

    <div v-if="props.error" class="hierarchy-error">{{ props.error }}</div>
    <div v-else-if="props.loading && rows.length === 0" class="hierarchy-hint">读取层级…</div>
    <div v-else-if="rows.length === 0" class="hierarchy-hint">没有匹配节点</div>

    <div ref="rowsRef" class="hierarchy-rows" role="listbox" aria-label="层级节点">
      <button
        v-for="item in rows"
        :key="item.key"
        type="button"
        role="option"
        :aria-selected="item.key === props.selectedKey"
        class="hierarchy-row"
        :class="{ selected: item.key === props.selectedKey, clickable: item.node.clickable }"
        :style="{ paddingLeft: rowIndent(item) }"
        :title="labelOf(item.node, 120)"
        @click="select(item)"
        @pointerenter="emit('hover', item.key)"
        @pointerleave="emit('hover', null)"
      >
        <TreeGuides :depth="item.depth" :indent="11" :extend="3" />
        <span class="row-class">{{ shortClass(item.node.class_name) }}</span>
        <span class="row-label">{{ labelOf(item.node, 80) }}</span>
      </button>
    </div>

    <div v-if="selected" class="hierarchy-detail">
      <div class="detail-title">{{ labelOf(selected.node, 120) }}</div>
      <div class="detail-meta">
        <span>{{ selected.node.package || '—' }}</span>
        <span class="mono">[{{ selected.node.bounds.join(',') }}]</span>
      </div>
      <div v-if="selected.node.text" class="detail-line">text：{{ selected.node.text }}</div>
      <div v-if="selected.node.content_desc" class="detail-line">desc：{{ selected.node.content_desc }}</div>
      <div v-if="selected.node.resource_id" class="detail-line">id：{{ selected.node.resource_id }}</div>
      <div class="selector-list">
        <button
          v-for="item in selectorRows()"
          :key="item.by"
          type="button"
          class="selector-chip"
          :title="`复制 ${item.full}`"
          @click="copyText(item.full)"
        >
          {{ item.full }}
        </button>
      </div>
      <div class="detail-actions">
        <el-button
          size="small"
          text
          :disabled="selectorRows().length === 0"
          @click="copyText(selectorRows()[0]?.full ?? '')"
        >
          复制最佳选择器
        </el-button>
      </div>
    </div>

    <details v-if="props.rawXml" class="hierarchy-raw">
      <summary>原始 XML</summary>
      <pre>{{ props.rawXml }}</pre>
    </details>
  </aside>
</template>

<style scoped>
.hierarchy-panel {
  position: absolute;
  top: 8px;
  right: 8px;
  bottom: 8px;
  z-index: 6;
  display: flex;
  flex-direction: column;
  width: 300px;
  min-height: 0;
  padding: 8px;
  border: 1px solid rgba(148, 163, 184, 0.28);
  border-radius: 8px;
  background: rgba(10, 14, 20, 0.93);
  color: #e2e8f0;
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(8px);
}

.hierarchy-head {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-bottom: 6px;
}

.hierarchy-head strong {
  color: #f1f5f9;
  font-size: 12px;
}

.hierarchy-head .el-button {
  background: transparent;
  border-color: rgba(148, 163, 184, 0.3);
  color: #cbd5e1;
}

.hierarchy-head .el-button:hover {
  background: rgba(148, 163, 184, 0.14);
}

.hierarchy-filters {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 6px 0;
}

.depth-field {
  display: flex;
  align-items: center;
  gap: 5px;
  flex: 1;
  color: #cbd5e1;
  font-size: 9.5px;
}

.hierarchy-panel :deep(.el-input__wrapper) {
  background: rgba(15, 23, 42, 0.72) !important;
  box-shadow: inset 0 0 0 1px rgba(148, 163, 184, 0.28) !important;
}

.hierarchy-panel :deep(.el-input__inner) {
  color: #e2e8f0;
}

.hierarchy-panel :deep(.el-checkbox__label) {
  color: #cbd5e1;
  font-size: 10px;
}

.hierarchy-panel .depth-field input {
  accent-color: #38bdf8;
}

.depth-field input {
  width: 100%;
  min-width: 40px;
}

.hierarchy-rows {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  border-top: 1px solid var(--line-soft);
}

.hierarchy-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 5px;
  width: 100%;
  min-height: 22px;
  padding-top: 2px;
  padding-right: 4px;
  padding-bottom: 2px;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: #e2e8f0;
  text-align: left;
  cursor: pointer;
}

.hierarchy-row:hover,
.hierarchy-row.selected {
  background: rgba(56, 189, 248, 0.17);
}

.hierarchy-row.clickable .row-class {
  color: var(--green);
}

.row-class {
  flex: none;
  color: #94a3b8;
  font-family: var(--mono);
  font-size: 8.5px;
}

.row-label {
  overflow: hidden;
  color: #e2e8f0;
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hierarchy-detail {
  flex: none;
  max-height: 42%;
  overflow-y: auto;
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--line-soft);
}

.detail-title {
  color: #f1f5f9;
  font-size: 10.5px;
  font-weight: 600;
}

.detail-meta {
  display: flex;
  gap: 7px;
  flex-wrap: wrap;
  margin-top: 3px;
  color: #94a3b8;
  font-size: 9px;
}

.detail-line {
  margin-top: 2px;
  overflow: hidden;
  color: #cbd5e1;
  font-size: 9.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.selector-list {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
  margin-top: 5px;
}

.selector-chip {
  max-width: 100%;
  padding: 2px 5px;
  overflow: hidden;
  border: 1px solid rgba(148, 163, 184, 0.3);
  border-radius: 4px;
  background: rgba(148, 163, 184, 0.12);
  color: #7dd3fc;
  font-family: var(--mono);
  font-size: 8.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}

.detail-actions {
  margin-top: 4px;
}

.hierarchy-raw {
  flex: none;
  margin-top: 5px;
  color: #cbd5e1;
  font-size: 9.5px;
}

.hierarchy-raw pre {
  max-height: 110px;
  overflow: auto;
  margin: 4px 0 0;
  padding: 5px;
  border-radius: 4px;
  background: rgba(148, 163, 184, 0.1);
  color: #cbd5e1;
  font-size: 8.5px;
  white-space: pre-wrap;
}

.hierarchy-error {
  padding: 8px 2px;
  color: #fca5a5;
  font-size: 10px;
}

.hierarchy-hint {
  padding: 8px 2px;
  color: #94a3b8;
  font-size: 10px;
}

.hierarchy-panel.is-embedded {
  position: static;
  width: 100%;
  height: 100%;
  max-height: none;
  padding: 0 9px 9px;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--ink);
  box-shadow: none;
  backdrop-filter: none;
}

.hierarchy-panel.is-embedded .hierarchy-head {
  margin: 0 -9px 7px;
  padding: 10px 9px 7px;
  border-bottom: 1px solid var(--line);
}

.hierarchy-panel.is-embedded .hierarchy-head strong {
  color: var(--ink);
}

.hierarchy-panel.is-embedded .hierarchy-head .el-button {
  border-color: var(--line);
  color: var(--muted);
}

.hierarchy-panel.is-embedded .hierarchy-head .el-button:hover {
  background: var(--surface-2);
}

.hierarchy-panel.is-embedded .depth-field,
.hierarchy-panel.is-embedded .detail-line,
.hierarchy-panel.is-embedded .hierarchy-raw {
  color: var(--muted);
}

.hierarchy-panel.is-embedded :deep(.el-input__wrapper) {
  background: var(--surface-2) !important;
  box-shadow: inset 0 0 0 1px var(--line) !important;
}

.hierarchy-panel.is-embedded :deep(.el-input__inner) {
  color: var(--ink);
}

.hierarchy-panel.is-embedded :deep(.el-checkbox__label) {
  color: var(--muted);
}

.hierarchy-panel.is-embedded .hierarchy-row {
  color: var(--ink);
}

.hierarchy-panel.is-embedded .hierarchy-row:hover,
.hierarchy-panel.is-embedded .hierarchy-row.selected {
  background: var(--accent-soft, rgba(56, 189, 248, 0.12));
}

.hierarchy-panel.is-embedded .row-class {
  color: var(--muted-2);
}

.hierarchy-panel.is-embedded .row-label {
  color: var(--ink);
}

.hierarchy-panel.is-embedded .detail-title {
  color: var(--ink);
}

.hierarchy-panel.is-embedded .detail-meta,
.hierarchy-panel.is-embedded .hierarchy-hint {
  color: var(--muted-2);
}

.hierarchy-panel.is-embedded .selector-chip {
  border-color: var(--line);
  background: var(--surface-2);
  color: var(--accent);
}

.hierarchy-panel.is-embedded .hierarchy-raw pre {
  background: var(--surface-2);
  color: var(--muted);
}

.hierarchy-panel.is-embedded .hierarchy-error {
  color: var(--red);
}
</style>
