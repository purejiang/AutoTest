<script setup lang="ts">
// 设备层级面板：标题/刷新耗时 + 顶部「当前截图 + 画框」+ 搜索筛选 + 可折叠树 + 底部节点详情。
// - drawer（默认）：控制台右侧抽屉。顶部展示真实截图与层级框，镜像本身不再叠框，操作镜像不受干扰；
// - embedded：嵌进「从截图选择」弹窗（截图舞台在弹窗外），这里不渲染预览。
// 底部详情区用切换按钮在「简介 / 原始 XML」之间切换：简介是选中节点的属性卡；原始 XML 是
// 选中元素在原始 dump 里的 <node> 片段（选中最顶部根节点时展示整份文档），取不到时按层级树重建。
// 画框/悬停信息由 devices/HierarchyOverlay 与 HierarchyNodeTooltip 渲染（控制台与拾取共用）。
import { computed, nextTick, ref, watch } from 'vue'

import type { InspectorNode, InspectorTree } from './lib/hierarchy'
import {
  boundsOf,
  boundsText,
  flagsOf,
  labelOf,
  nodeKind,
  nodeSubLabel,
  nodesWithinDepth,
  selectorText,
  shortClass,
} from './lib/hierarchy'
import { selectedXmlForNode, xmlHighlightHtml } from './lib/rawXml'
import AppTabs from '@/components/AppTabs.vue'
import type { AppTabItem } from '@/components/appTabs'
import CopyButton from '@/components/CopyButton.vue'
import HierarchyOverlay, { type HierarchyOverlayBox } from './HierarchyOverlay.vue'
import SignalIcon from '@/components/SignalIcon.vue'
import TreeGuides from '@/components/TreeGuides.vue'

const props = withDefaults(
  defineProps<{
    tree: InspectorTree
    /** drawer = 控制台抽屉（默认）；embedded = 拾取弹窗内嵌（无预览/底部动作/关闭按钮）。 */
    variant?: 'drawer' | 'embedded'
    /** 当前屏幕截图 objectURL（drawer 顶部预览用；embedded 忽略）。 */
    imageUrl?: string | null
    selectedKey?: string | null
    hoveredKey?: string | null
    depth?: number
    onlyClickable?: boolean
    loading?: boolean
    error?: string | null
    rawXml?: string | null
    /** 驱动不提供原始 XML 时的原因（后端 raw_unavailable），用于详情区提示。 */
    rawUnavailable?: string | null
    maxVisible?: number
    elapsedMs?: number | null
  }>(),
  {
    variant: 'drawer',
    imageUrl: null,
    selectedKey: null,
    hoveredKey: null,
    depth: Number.POSITIVE_INFINITY,
    onlyClickable: false,
    loading: false,
    error: null,
    rawXml: null,
    rawUnavailable: null,
    maxVisible: 3000,
    elapsedMs: null,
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

const SEARCH_PLACEHOLDER = '搜索 text / resource-id / class'
const TREE_INDENT = 18
const TREE_BASE_PADDING = 8
const TREE_CHEVRON_WIDTH = 14
// 竖线对齐祖先行的折叠按钮中心：内容起点 = depth*18 + 8，按钮中心再 + 7。
const TREE_GUIDE_START = TREE_BASE_PADDING + TREE_CHEVRON_WIDTH / 2
const DETAIL_TABS: readonly AppTabItem[] = [
  { key: 'info', label: '简介' },
  { key: 'raw', label: '原始 XML' },
]

const search = ref('')
const collapsedKeys = ref<string[]>([])
const detailTab = ref<'info' | 'raw'>('info')
const detailCollapsed = ref(false)
const rowsRef = ref<HTMLElement | null>(null)

const maxDepth = computed(() => Math.max(0, props.tree.maxDepth))
const currentDepth = computed(() => Math.min(props.depth, maxDepth.value))
const keyword = computed(() => search.value.trim().toLowerCase())

const nodeByKey = computed(() => {
  const map = new Map<string, InspectorNode>()
  for (const item of props.tree.flat) map.set(item.key, item)
  return map
})

const selected = computed<InspectorNode | null>(
  () => props.tree.flat.find((item) => item.key === props.selectedKey) ?? null,
)

function hasChildren(item: InspectorNode): boolean {
  return item.children.length > 0
}

function isCollapsed(key: string): boolean {
  return collapsedKeys.value.includes(key)
}

function hasCollapsedAncestor(item: InspectorNode): boolean {
  let parentKey = item.parentKey
  while (parentKey) {
    if (isCollapsed(parentKey)) return true
    parentKey = nodeByKey.value.get(parentKey)?.parentKey ?? null
  }
  return false
}

function matchesSearch(item: InspectorNode): boolean {
  const needle = keyword.value
  if (!needle) return true
  const node = item.node
  return [item.key, node.class_name, node.text, node.content_desc, node.resource_id, node.package]
    .join(' ')
    .toLowerCase()
    .includes(needle)
}

const rows = computed<InspectorNode[]>(() => {
  let list = nodesWithinDepth(props.tree, currentDepth.value)
    .filter((item) => item.node.visible !== false)
    .filter((item) => !props.onlyClickable || item.node.clickable)
    .filter(matchesSearch)
  if (!keyword.value) list = list.filter((item) => !hasCollapsedAncestor(item))
  return list.slice(0, props.maxVisible)
})

const filtersActive = computed(
  () => currentDepth.value < maxDepth.value || props.onlyClickable,
)
const depthLabel = computed(() =>
  currentDepth.value >= maxDepth.value ? '全部' : `${currentDepth.value} 层`,
)

const elapsedLabel = computed(() => {
  const ms = props.elapsedMs
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms <= 0) return ''
  return ms < 1000 ? `${(ms / 1000).toFixed(2)}s` : `${(ms / 1000).toFixed(1)}s`
})
const metaText = computed(() => elapsedLabel.value || `${props.tree.nodeCount} 节点`)
const metaTitle = computed(() => {
  const dump = elapsedLabel.value ? ` · 获取耗时 ${elapsedLabel.value}` : ''
  return `${props.tree.nodeCount} 个节点${dump}`
})

const infoRows = computed<Array<{ label: string; value: string }>>(() => {
  const node = selected.value?.node
  if (!node) return []
  const rows: Array<{ label: string; value: string }> = [
    { label: 'class', value: String(node.class_name ?? '').trim() || '—' },
    { label: 'text', value: String(node.text ?? '').trim() || '—' },
  ]
  const desc = String(node.content_desc ?? '').trim()
  if (desc) rows.push({ label: 'content-desc', value: desc })
  rows.push({ label: 'resource-id', value: String(node.resource_id ?? '').trim() || '—' })
  if (node.package) rows.push({ label: 'package', value: node.package })
  rows.push({ label: 'bounds', value: boundsText(node) })
  rows.push({ label: '状态', value: flagsOf(node) })
  rows.push({ label: '选择器', value: selectorText(node) })
  return rows
})
const bestSelector = computed(() => (selected.value ? selectorText(selected.value.node) : ''))
const selectedLabel = computed(() => (selected.value ? labelOf(selected.value.node, 40) : ''))
/** 选中元素的 XML：根节点为整份原始文档，其余节点为对应 <node> 片段；取不到原始 XML 时按树重建。 */
const selectedXml = computed(() => selectedXmlForNode(props.rawXml, props.tree, selected.value))
/** 语法着色后的 HTML（内部已转义全部文本；超长文档退化为纯文本）。 */
const selectedXmlHtml = computed(() => (selectedXml.value ? xmlHighlightHtml(selectedXml.value.xml) : ''))
const rawNote = computed(() => {
  if (!selectedXml.value || selectedXml.value.source !== 'rebuilt') return ''
  if (!props.rawXml) {
    return `${props.rawUnavailable || '当前驱动不提供原始 XML'}，以下为按层级树重建的 XML`
  }
  return '原始 XML 与当前层级不同步，以下为按层级树重建的 XML'
})

function setDetailTab(key: string): void {
  detailTab.value = key === 'raw' ? 'raw' : 'info'
  // 折叠状态下点页签 = 展开并切到对应视图。
  detailCollapsed.value = false
}

function toggleDetail(): void {
  detailCollapsed.value = !detailCollapsed.value
}


function rowIndent(item: InspectorNode): string {
  return `${Math.min(item.depth, 12) * TREE_INDENT + TREE_BASE_PADDING}px`
}

function select(item: InspectorNode): void {
  emit('update:selectedKey', item.key)
}

function toggleCollapse(item: InspectorNode): void {
  if (!hasChildren(item)) return
  collapsedKeys.value = isCollapsed(item.key)
    ? collapsedKeys.value.filter((key) => key !== item.key)
    : [...collapsedKeys.value, item.key]
}

function expandAll(): void {
  collapsedKeys.value = []
}

function collapseAll(): void {
  collapsedKeys.value = props.tree.flat.filter((item) => hasChildren(item)).map((item) => item.key)
}


// ---------------------------------------------------------------- 顶部截图预览（真实截图 + 画框）

const previewRef = ref<HTMLImageElement | null>(null)

const previewViewBox = computed(() => {
  const root = props.tree.roots[0]?.node
  if (!root) return '0 0 1 1'
  const [x1, y1, x2, y2] = boundsOf(root)
  const width = x2 - x1
  const height = y2 - y1
  if (width <= 0 || height <= 0) return '0 0 1 1'
  return `${x1} ${y1} ${width} ${height}`
})

/** 预览画框只画「有意义的框」：前两层 + 可点击 + 选中/悬停，避免整张图被线框铺满。 */
const previewBoxes = computed<HierarchyOverlayBox[]>(() => {
  if (props.tree.nodeCount === 0) return []
  return nodesWithinDepth(props.tree, currentDepth.value)
    .filter((item) => item.node.visible !== false)
    .filter((item) => !props.onlyClickable || item.node.clickable)
    .filter(
      (item) =>
        item.depth <= 2 ||
        item.node.clickable ||
        item.key === props.selectedKey ||
        item.key === props.hoveredKey,
    )
    .slice(0, 3000)
    .flatMap((item) => {
      const [x1, y1, x2, y2] = boundsOf(item.node)
      const width = x2 - x1
      const height = y2 - y1
      if (width <= 0 || height <= 0) return []
      return [
        {
          key: item.key,
          label: labelOf(item.node, 40),
          x: x1,
          y: y1,
          width,
          height,
          depth: item.depth,
          clickable: item.node.clickable,
          visible: item.node.visible,
        },
      ]
    })
})

function selectKey(key: string): void {
  emit('update:selectedKey', key)
}

function hoverKey(key: string | null): void {
  emit('hover', key)
}

// ---------------------------------------------------------------- 交互

function setDepth(value: number | string): void {
  emit('update:depth', Number(value))
}

function setOnlyClickable(value: boolean): void {
  emit('update:onlyClickable', value)
}

function clearSearch(): void {
  search.value = ''
}

watch(
  () => props.tree,
  () => {
    collapsedKeys.value = []
  },
)

watch(
  () => props.selectedKey,
  async (key) => {
    if (!key) return
    // 选中的行被折叠时自动展开其祖先，保证镜像/树联动可见。
    let parentKey = nodeByKey.value.get(key)?.parentKey ?? null
    while (parentKey) {
      collapsedKeys.value = collapsedKeys.value.filter((item) => item !== parentKey)
      parentKey = nodeByKey.value.get(parentKey)?.parentKey ?? null
    }
    if (search.value && !rows.value.some((row) => row.key === key)) search.value = ''
    await nextTick()
    rowsRef.value
      ?.querySelector<HTMLElement>('.hierarchy-row.is-selected')
      ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  },
  { flush: 'post' },
)

// 供 placeholder 计算；保留一个可读的标题。
function rowTitle(item: InspectorNode): string {
  return labelOf(item.node, 120)
}
</script>

<template>
  <aside class="hierarchy-panel" aria-label="设备层级">
    <header class="hierarchy-head">
      <strong>设备层级</strong>
      <span class="hierarchy-meta" :title="metaTitle">{{ metaText }}</span>
      <span class="spacer" />
      <button
        type="button"
        class="hierarchy-icon-btn"
        title="刷新层级"
        aria-label="刷新层级"
        :disabled="props.loading"
        @click="emit('refresh')"
      >
        <SignalIcon name="refresh" :size="14" :class="{ 'is-spinning': props.loading }" />
      </button>
      <button
        v-if="variant === 'drawer'"
        type="button"
        class="hierarchy-icon-btn"
        title="关闭层级"
        aria-label="关闭层级"
        @click="emit('close')"
      >
        <SignalIcon name="x" :size="14" />
      </button>
    </header>

    <div v-if="variant === 'drawer'" class="hierarchy-preview">
      <div v-if="props.imageUrl" class="hierarchy-preview-frame">
        <img
          ref="previewRef"
          class="hierarchy-preview-img"
          :src="props.imageUrl"
          alt="设备当前屏幕截图"
          draggable="false"
        />
        <HierarchyOverlay
          :target="previewRef"
          :boxes="previewBoxes"
          :view-box="previewViewBox"
          :selected-key="props.selectedKey"
          :hovered-key="props.hoveredKey"
          label-mode="selected"
          @hover="hoverKey"
          @select="selectKey"
        />
      </div>
      <div v-else class="hierarchy-preview-placeholder hint">
        {{ props.loading ? '正在截取当前屏幕…' : '暂无截图，点刷新重试' }}
      </div>
    </div>

    <div class="hierarchy-search-row">
      <div class="hierarchy-search">
        <SignalIcon name="search" :size="13" />
        <input
          v-model="search"
          type="text"
          :placeholder="SEARCH_PLACEHOLDER"
          aria-label="搜索层级节点"
          @keydown.esc="clearSearch"
        />
        <button
          v-if="search"
          type="button"
          class="hierarchy-search-clear"
          title="清空搜索"
          aria-label="清空搜索"
          @click="clearSearch"
        >
          <SignalIcon name="x" :size="11" />
        </button>
      </div>
      <el-popover trigger="click" placement="bottom-end" :width="260" popper-class="hierarchy-filter-pop">
        <template #reference>
          <button
            type="button"
            class="hierarchy-icon-btn hierarchy-filter-btn"
            :class="{ 'is-active': filtersActive }"
            title="深度 / 只看可点击"
            aria-label="筛选层级"
          >
            <SignalIcon name="filter" :size="14" />
            <span v-if="filtersActive" class="hierarchy-filter-dot" />
          </button>
        </template>
        <div class="hierarchy-filter">
          <div class="hierarchy-filter-head">
            <span>筛选</span>
            <span>{{ depthLabel }}</span>
          </div>
          <label class="hierarchy-filter-row">
            <span>深度</span>
            <input
              type="range"
              min="0"
              :max="maxDepth"
              :value="currentDepth"
              :disabled="maxDepth <= 0"
              @input="setDepth(($event.target as HTMLInputElement).value)"
            />
          </label>
          <label class="hierarchy-filter-check">
            <input
              type="checkbox"
              :checked="props.onlyClickable"
              @change="setOnlyClickable(($event.target as HTMLInputElement).checked)"
            />
            <span>只看可点击</span>
          </label>
          <div class="hierarchy-filter-actions">
            <button type="button" @click="expandAll">全部展开</button>
            <button type="button" @click="collapseAll">全部收起</button>
          </div>
        </div>
      </el-popover>
    </div>

    <div v-if="props.error" class="hierarchy-error">{{ props.error }}</div>
    <div v-else-if="props.loading && rows.length === 0" class="hierarchy-hint">读取层级…</div>
    <div v-else-if="rows.length === 0" class="hierarchy-hint">
      {{ keyword ? '没有匹配节点' : '暂无层级数据（设备可能离线或未授权 uiautomator）' }}
    </div>

    <div ref="rowsRef" class="hierarchy-rows" role="listbox" aria-label="层级节点">
      <div
        v-for="item in rows"
        :key="item.key"
        role="option"
        tabindex="0"
        :aria-selected="item.key === props.selectedKey"
        class="hierarchy-row"
        :class="{
          'is-selected': item.key === props.selectedKey,
          'is-hovered': item.key === props.hoveredKey,
          'is-clickable': item.node.clickable,
        }"
        :style="{ paddingLeft: rowIndent(item) }"
        :title="rowTitle(item)"
        @click="select(item)"
        @keydown.enter.prevent="select(item)"
        @pointerenter="hoverKey(item.key)"
        @pointerleave="hoverKey(null)"
      >
        <TreeGuides
          :depth="Math.min(item.depth, 12)"
          :indent="TREE_INDENT"
          :start-offset="TREE_GUIDE_START"
          :elbow="false"
        />
        <button
          v-if="hasChildren(item)"
          type="button"
          class="hierarchy-chev"
          :aria-expanded="!isCollapsed(item.key)"
          :title="isCollapsed(item.key) ? '展开子节点' : '收起子节点'"
          @click.stop="toggleCollapse(item)"
        >
          <SignalIcon :name="isCollapsed(item.key) ? 'chev-right' : 'chev-down'" :size="10" />
        </button>
        <span v-else class="hierarchy-chev-placeholder" />
        <span class="hierarchy-kind">{{ nodeKind(item.node) }}</span>
        <span class="hierarchy-class">{{ shortClass(item.node.class_name) }}</span>
        <span v-if="nodeSubLabel(item.node)" class="hierarchy-sub">· {{ nodeSubLabel(item.node) }}</span>
      </div>
    </div>

    <section
      class="hierarchy-detail"
      :class="{ 'is-collapsed': detailCollapsed }"
      aria-label="节点详情"
    >
      <div class="hierarchy-detail-head">
        <AppTabs
          :model-value="detailTab"
          :items="DETAIL_TABS"
          variant="segmented"
          aria-label="节点详情视图"
          @update:model-value="setDetailTab"
        />
        <div class="hierarchy-detail-tools">
          <span v-if="selected" class="hierarchy-detail-target" :title="selectedLabel">
            {{ selectedLabel }}
          </span>
          <button
            type="button"
            class="hierarchy-icon-btn hierarchy-detail-toggle"
            :title="detailCollapsed ? '展开节点详情' : '收起节点详情'"
            :aria-label="detailCollapsed ? '展开节点详情' : '收起节点详情'"
            :aria-expanded="!detailCollapsed"
            @click="toggleDetail"
          >
            <SignalIcon :name="detailCollapsed ? 'chev-right' : 'chev-down'" :size="12" />
          </button>
        </div>
      </div>
      <template v-if="!detailCollapsed">
        <div v-if="detailTab === 'info'" class="hierarchy-detail-body">
          <div v-if="selected" class="hierarchy-info" aria-label="节点信息">
            <div v-for="row in infoRows" :key="row.label" class="hierarchy-ir">
              <span>{{ row.label }}</span>
              <strong :title="row.value">{{ row.value }}</strong>
            </div>
          </div>
          <div v-else class="hierarchy-empty-detail">选择树节点查看简介</div>
        </div>
        <div v-else class="hierarchy-detail-body">
          <template v-if="selectedXml">
            <div v-if="selectedXml.source === 'rebuilt'" class="hierarchy-raw-note">{{ rawNote }}</div>
            <!-- eslint-disable-next-line vue/no-v-html -- xmlHighlightHtml 已转义全部文本 -->
            <pre class="hierarchy-raw" v-html="selectedXmlHtml"></pre>
          </template>
          <div v-else class="hierarchy-empty-detail">选择树节点查看原始 XML</div>
        </div>
      </template>
    </section>

    <footer v-if="variant === 'drawer'" class="hierarchy-foot">
      <CopyButton
        :value="bestSelector"
        text="复制选择器"
        :title="bestSelector ? '复制选择器' : '先选择节点'"
        :disabled="!bestSelector"
        class="hierarchy-copy"
      />
    </footer>
  </aside>
</template>

<style scoped>
.hierarchy-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--panel);
  color: var(--ink);
}

.hierarchy-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  height: 48px;
  padding: 0 14px;
  border-bottom: 1px solid var(--line);
}

.hierarchy-head strong {
  color: var(--ink);
  font-size: 13px;
  font-weight: 600;
}

.hierarchy-meta {
  flex: none;
  padding: 2px 6px;
  border: 1px solid var(--line);
  border-radius: 4px;
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 9.5px;
}

.hierarchy-head .spacer {
  flex: 1;
}

.hierarchy-icon-btn {
  position: relative;
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  flex: none;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}

.hierarchy-icon-btn:hover:not(:disabled) {
  background: var(--panel-2);
  color: var(--ink);
}

.hierarchy-icon-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.is-spinning {
  animation: hierarchy-spin 0.8s linear infinite;
}

@keyframes hierarchy-spin {
  to {
    transform: rotate(360deg);
  }
}

.hierarchy-preview {
  display: grid;
  place-items: center;
  flex: none;
  padding: 10px 12px;
  border-bottom: 1px solid var(--line);
  background: var(--stage);
}

.hierarchy-preview-frame {
  position: relative;
  display: inline-flex;
  max-width: 100%;
}

.hierarchy-preview-img {
  display: block;
  width: auto;
  height: auto;
  max-width: 100%;
  max-height: clamp(180px, 30vh, 320px);
  border-radius: var(--r-sm);
  background: var(--stage);
}

.hierarchy-preview-placeholder {
  padding: 20px 0;
}

.hierarchy-search-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
  padding: 10px 12px;
  border-bottom: 1px solid var(--line);
}

.hierarchy-search {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--panel-2);
  color: var(--muted-2);
}

.hierarchy-search input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--ink);
  font-size: 11.5px;
}

.hierarchy-search input::placeholder {
  color: var(--muted-2);
}

.hierarchy-search-clear {
  display: grid;
  place-items: center;
  width: 16px;
  height: 16px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--muted-2);
  cursor: pointer;
}

.hierarchy-search-clear:hover {
  background: var(--panel-3);
  color: var(--ink);
}

.hierarchy-filter-btn.is-active {
  background: var(--accent-soft);
  color: var(--accent);
}

.hierarchy-filter-dot {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--accent);
}

.hierarchy-rows {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 6px 8px;
}

.hierarchy-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-height: 26px;
  padding-top: 2px;
  padding-right: 6px;
  padding-bottom: 2px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--ink-2);
  text-align: left;
  cursor: pointer;
}

.hierarchy-row > :not(.tree-guides) {
  position: relative;
  z-index: 1;
}

.hierarchy-row:hover,
.hierarchy-row.is-hovered {
  background: var(--panel-2);
}

.hierarchy-row.is-selected {
  background: var(--accent-soft);
  color: var(--accent);
}

.hierarchy-chev,
.hierarchy-chev-placeholder {
  display: grid;
  place-items: center;
  width: 14px;
  height: 18px;
  flex: none;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--muted-2);
}

.hierarchy-chev {
  cursor: pointer;
}

.hierarchy-chev:hover {
  color: var(--ink);
}

.hierarchy-kind {
  flex: none;
  min-width: 38px;
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 9px;
}

.hierarchy-class {
  flex: none;
  color: var(--ink-2);
  font-size: 11.5px;
}

.hierarchy-row.is-clickable .hierarchy-kind {
  color: var(--pass);
}

.hierarchy-sub {
  min-width: 0;
  overflow: hidden;
  color: var(--muted-2);
  font-size: 10.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hierarchy-row.is-selected .hierarchy-class,
.hierarchy-row.is-selected .hierarchy-sub {
  color: var(--accent);
}

.hierarchy-detail {
  display: flex;
  flex-direction: column;
  flex: none;
  height: clamp(176px, 34%, 280px);
  min-height: 0;
  border-top: 1px solid var(--line);
  background: var(--panel);
}

.hierarchy-detail.is-collapsed {
  height: auto;
}

.hierarchy-detail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex: none;
  padding: 8px 12px 6px;
}

.hierarchy-detail.is-collapsed .hierarchy-detail-head {
  padding-bottom: 8px;
}

.hierarchy-detail-tools {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  flex: 1;
  min-width: 0;
}

.hierarchy-detail-target {
  min-width: 0;
  overflow: hidden;
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 9.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hierarchy-detail-toggle {
  width: 22px;
  height: 22px;
}

.hierarchy-detail-body {
  flex: 1;
  min-height: 0;
  padding: 0 12px 10px;
  overflow-y: auto;
}

.hierarchy-info {
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 8px;
}

.hierarchy-ir {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-height: 30px;
  padding: 0 10px;
  font-size: 11.5px;
}

.hierarchy-ir + .hierarchy-ir {
  border-top: 1px solid var(--line-soft);
}

.hierarchy-ir > span {
  flex: none;
  color: var(--muted);
}

.hierarchy-ir > strong {
  min-width: 0;
  overflow: hidden;
  color: var(--ink-2);
  font-family: var(--mono);
  font-size: 10.5px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hierarchy-empty-detail {
  padding: 14px 0;
  color: var(--muted-2);
  font-size: 10.5px;
  text-align: center;
}

.hierarchy-raw-note {
  margin-bottom: 6px;
  padding: 4px 8px;
  border-radius: 5px;
  background: var(--panel-2);
  color: var(--muted);
  font-size: 10px;
}

.hierarchy-raw {
  margin: 0;
  padding: 10px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--panel-2);
  color: var(--ink-2);
  font-family: var(--mono);
  font-size: 10.5px;
  font-variant-ligatures: none;
  font-feature-settings: 'liga' 0, 'calt' 0;
  font-weight: 400;
  line-height: 1.5;
  tab-size: 2;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
}

.hierarchy-raw :deep(.xml-tag) {
  color: var(--accent);
}

.hierarchy-raw :deep(.xml-attr) {
  color: var(--muted);
}

.hierarchy-raw :deep(.xml-val) {
  color: var(--ink);
}

.hierarchy-raw :deep(.xml-punct),
.hierarchy-raw :deep(.xml-decl) {
  color: var(--muted-2);
}

.hierarchy-foot {
  display: flex;
  gap: 7px;
  flex: none;
  padding: 10px 12px;
  border-top: 1px solid var(--line);
}

.hierarchy-foot :deep(.hierarchy-copy) {
  flex: 1;
  width: auto;
  height: 30px;
  gap: 5px;
  border: 1px solid var(--line);
  border-radius: 6px;
  color: var(--ink-2);
  font-size: 11px;
}

.hierarchy-foot :deep(.hierarchy-copy:hover:not(:disabled)) {
  background: var(--panel-2);
  color: var(--ink);
}

.hierarchy-error {
  padding: 8px 12px;
  color: var(--red);
  font-size: 10.5px;
}

.hierarchy-hint {
  padding: 10px 12px;
  color: var(--muted-2);
  font-size: 10.5px;
}
</style>

<style>
/* el-popover 内容会 teleport 到 body，不能走 scoped。 */
.hierarchy-filter-pop {
  padding: 10px 12px;
}

.hierarchy-filter-pop .hierarchy-filter {
  display: flex;
  flex-direction: column;
  gap: 9px;
  color: var(--ink-2);
  font-size: 11px;
}

.hierarchy-filter-pop .hierarchy-filter-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 9.5px;
}

.hierarchy-filter-pop .hierarchy-filter-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.hierarchy-filter-pop .hierarchy-filter-row span {
  flex: none;
  color: var(--muted);
}

.hierarchy-filter-pop .hierarchy-filter-row input {
  flex: 1;
  accent-color: var(--accent);
}

.hierarchy-filter-pop .hierarchy-filter-check {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--muted);
}

.hierarchy-filter-pop .hierarchy-filter-check input {
  accent-color: var(--accent);
}

.hierarchy-filter-pop .hierarchy-filter-actions {
  display: flex;
  gap: 6px;
  border-top: 1px solid var(--line-soft);
  padding-top: 8px;
}

.hierarchy-filter-pop .hierarchy-filter-actions button {
  flex: 1;
  height: 26px;
  border: 1px solid var(--line);
  border-radius: 5px;
  background: transparent;
  color: var(--ink-2);
  font-size: 10.5px;
  cursor: pointer;
}

.hierarchy-filter-pop .hierarchy-filter-actions button:hover {
  background: var(--panel-2);
}
</style>
