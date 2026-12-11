// 层级树检查器的纯逻辑（无 Vue / 无 DOM）：
// - 把后端 HierarchyNode 精简树包成带 key/深度/文档序号的 InspectorNode；
// - 截图坐标 <-> 设备坐标的换算（截图与层级默认同一坐标系，异常时按比例兜底）；
// - 点击点 -> 祖先链（根→叶），供「按层级选元素」；
// - 节点 -> Target（by/value/index），index 的算法与后端 selectors.py 完全一致，
//   保证前端拾取出来的元素回放时能命中同一个节点。
//
// 与后端的一致性依据（backend/app/android/selectors.py）：
// - 匹配只考虑 visible 节点，按先序遍历（文档顺序）取第 index 个；
// - text / content_desc 都是 trim 后精确相等；resource_id 默认按本地 ID 比较（忽略宿主包前缀）；
// - 录制归因的选择器优先级是 text > content_desc > resource_id（recorder/convert.py）。

import type { HierarchyNode, Target, TargetBy } from '@/types/api'

import { canonicalResourceId, resourceIdMatches } from './resourceId'

/** 可作为元素定位的属性（point 是坐标，不在此列）。 */
export type SelectorBy = 'text' | 'content_desc' | 'resource_id'

/** 层级树组件（el-tree）用的精简行结构。 */
export interface InspectorTreeRow {
  key: string
  node: HierarchyNode
  depth: number
  children: InspectorTreeRow[]
}

export interface InspectorNode {
  /** 稳定的树 key：根为 '0'，子节点为 '父key-序号'。 */
  key: string
  node: HierarchyNode
  /** 层级深度（根 = 0）。 */
  depth: number
  /** 先序文档序号（含根，与后端 flatten 顺序一致）。 */
  order: number
  parentKey: string | null
  children: InspectorNode[]
}

export interface InspectorTree {
  roots: InspectorNode[]
  /** 先序展开（含根），顺序与后端 hierarchy.flatten 一致。 */
  flat: InspectorNode[]
  maxDepth: number
  nodeCount: number
}

export interface InspectorScale {
  /** 设备坐标 -> 截图坐标的比例；1 表示截图与层级同尺寸。 */
  sx: number
  sy: number
  /** 截图原始像素尺寸（未加载时为 0）。 */
  width: number
  height: number
}

export interface InspectorBox {
  x: number
  y: number
  width: number
  height: number
}

export const EMPTY_TREE: InspectorTree = { roots: [], flat: [], maxDepth: 0, nodeCount: 0 }

/** 选择器候选顺序：与录制归因一致（文本最可读、最稳定）。 */
export const SELECTOR_ORDER: readonly SelectorBy[] = ['text', 'content_desc', 'resource_id']

const SELECTOR_FIELD: Record<SelectorBy, keyof HierarchyNode> = {
  text: 'text',
  content_desc: 'content_desc',
  resource_id: 'resource_id',
}

// ---------------------------------------------------------------- 建树

export function buildInspectorTree(root: HierarchyNode | null | undefined): InspectorTree {
  if (!root || typeof root !== 'object') return EMPTY_TREE
  const flat: InspectorNode[] = []
  let maxDepth = 0

  const build = (
    node: HierarchyNode,
    key: string,
    depth: number,
    parentKey: string | null,
  ): InspectorNode => {
    const item: InspectorNode = { key, node, depth, order: flat.length, parentKey, children: [] }
    flat.push(item)
    if (depth > maxDepth) maxDepth = depth
    const children = Array.isArray(node.children) ? node.children : []
    item.children = children.map((child, index) => build(child, `${key}-${index}`, depth + 1, key))
    return item
  }

  const roots = [build(root, '0', 0, null)]
  return { roots, flat, maxDepth, nodeCount: flat.length }
}

/** 按最大深度截取的 flat（用于「显示到第 N 层」）。 */
export function nodesWithinDepth(tree: InspectorTree, maxDepth: number): InspectorNode[] {
  if (maxDepth >= tree.maxDepth) return tree.flat
  return tree.flat.filter((item) => item.depth <= maxDepth)
}


// ---------------------------------------------------------------- 树行展示

/**
 * 层级树行左侧的短类型标签（对齐 v0.3.0 设计稿的 kind）：
 * frame / linear / text / img / recycler / input / button 等。
 */
export function nodeKind(node: HierarchyNode): string {
  const short = shortClass(node.class_name)
  const exact: Record<string, string> = {
    FrameLayout: 'frame',
    LinearLayout: 'linear',
    RelativeLayout: 'layout',
    ConstraintLayout: 'layout',
    GridLayout: 'layout',
    TextView: 'text',
    EditText: 'input',
    AutoCompleteTextView: 'input',
    Button: 'button',
    ImageButton: 'img',
    ImageView: 'img',
    RecyclerView: 'recycler',
    ListView: 'list',
    GridView: 'list',
    ScrollView: 'scroll',
    HorizontalScrollView: 'scroll',
    ViewPager: 'pager',
    ViewPager2: 'pager',
    WebView: 'web',
    Switch: 'switch',
    CheckBox: 'check',
    RadioButton: 'radio',
    ProgressBar: 'progress',
    SeekBar: 'seek',
    Toolbar: 'bar',
  }
  if (exact[short]) return exact[short]
  const lower = short.toLowerCase()
  if (lower.includes('edit')) return 'input'
  if (lower.includes('image')) return 'img'
  if (lower.includes('button')) return 'button'
  if (lower.includes('recycler')) return 'recycler'
  if (lower.includes('text')) return 'text'
  if (lower.includes('layout')) return 'layout'
  return lower || 'node'
}

/** 树行的可读副标签：优先文本，其次内容描述，最后本地 resource-id。 */
export function nodeSubLabel(node: HierarchyNode, maxLength = 28): string {
  const text = String(node.text ?? '').trim()
  if (text) return truncateLabel(`「${text}」`, maxLength)
  const desc = String(node.content_desc ?? '').trim()
  if (desc) return truncateLabel(`「${desc}」`, maxLength)
  const id = canonicalResourceId(node.resource_id)
  if (id) return truncateLabel(`id/${id.split('/').pop() || id}`, maxLength)
  return ''
}

function truncateLabel(value: string, maxLength: number): string {
  return value.length > maxLength ? `${value.slice(0, Math.max(0, maxLength - 1))}…` : value
}

// ---------------------------------------------------------------- 几何

export function boundsOf(node: HierarchyNode): [number, number, number, number] {
  const raw = Array.isArray(node.bounds) ? node.bounds : []
  const x1 = Number(raw[0]) || 0
  const y1 = Number(raw[1]) || 0
  const x2 = Number(raw[2]) || 0
  const y2 = Number(raw[3]) || 0
  return [x1, y1, x2, y2]
}

export function areaOf(node: HierarchyNode): number {
  const [x1, y1, x2, y2] = boundsOf(node)
  return Math.max(0, x2 - x1) * Math.max(0, y2 - y1)
}

export function containsPoint(node: HierarchyNode, x: number, y: number): boolean {
  const [x1, y1, x2, y2] = boundsOf(node)
  return x2 > x1 && y2 > y1 && x >= x1 && x <= x2 && y >= y1 && y <= y2
}

/**
 * 截图与层级的比例：默认 1:1（screencap 与 uiautomator 同坐标系）；
 * 仅当层级范围超出截图尺寸（缩放过截图 / FakeDriver 的 1×1 PNG）时按比例缩小。
 */
export function computeScale(tree: InspectorTree, pngWidth: number, pngHeight: number): InspectorScale {
  let maxX = 0
  let maxY = 0
  for (const { node } of tree.flat) {
    const [, , x2, y2] = boundsOf(node)
    if (x2 > maxX) maxX = x2
    if (y2 > maxY) maxY = y2
  }
  const sx = maxX > pngWidth && pngWidth > 0 ? pngWidth / maxX : 1
  const sy = maxY > pngHeight && pngHeight > 0 ? pngHeight / maxY : 1
  return { sx, sy, width: pngWidth, height: pngHeight }
}

export function scaledBox(node: HierarchyNode, scale: InspectorScale): InspectorBox {
  const [x1, y1, x2, y2] = boundsOf(node)
  return {
    x: x1 * scale.sx,
    y: y1 * scale.sy,
    width: Math.max(0, (x2 - x1) * scale.sx),
    height: Math.max(0, (y2 - y1) * scale.sy),
  }
}

// ---------------------------------------------------------------- 命中链

/**
 * 点击点所在的祖先链（根→叶）。
 *
 * 同一层有多个节点同时包含该点时取**面积最小**的（更具体）；面积相同取文档顺序靠后的
 * （uiautomator 里后绘制的在上层）。
 */
export function chainAt(tree: InspectorTree, x: number, y: number): InspectorNode[] {
  const chain: InspectorNode[] = []
  let level: InspectorNode[] = tree.roots
  for (;;) {
    let best: InspectorNode | null = null
    let bestArea = Number.POSITIVE_INFINITY
    for (const item of level) {
      if (!containsPoint(item.node, x, y)) continue
      const area = areaOf(item.node)
      if (area <= bestArea) {
        best = item
        bestArea = area
      }
    }
    if (!best) break
    chain.push(best)
    level = best.children
  }
  return chain
}

// ---------------------------------------------------------------- 选择器 / Target

/** 节点上可用的定位属性（text > content_desc > resource_id）。 */
export function selectorsOf(node: HierarchyNode): Array<{ by: SelectorBy; value: string }> {
  const result: Array<{ by: SelectorBy; value: string }> = []
  for (const by of SELECTOR_ORDER) {
    const value = String((node[SELECTOR_FIELD[by]] as string | undefined) ?? '').trim()
    if (value) result.push({ by, value })
  }
  return result
}

export function valueOf(node: HierarchyNode, by: SelectorBy): string {
  const raw = node[SELECTOR_FIELD[by]] as string | undefined
  const value = typeof raw === 'string' ? raw : ''
  return by === 'resource_id' ? canonicalResourceId(value) : value
}

function matches(nodes: HierarchyNode, by: SelectorBy, wanted: string): boolean {
  const current = (nodes[SELECTOR_FIELD[by]] as string | undefined) ?? ''
  if (by === 'resource_id') return resourceIdMatches(current, wanted)
  return String(current).trim() === wanted
}

/**
 * 与后端 `selectors.select_node` 相同的 index 计算：只看 visible 节点，
 * 按先序遍历把同选择器命中依次编号，返回该节点在其中的 0 基序号。
 */
export function matchIndex(tree: InspectorTree, node: HierarchyNode, by: SelectorBy, value: string): number {
  const wanted = value.trim()
  if (!wanted) return 0
  let index = 0
  for (const item of tree.flat) {
    const current = item.node
    if (!current.visible) continue
    if (!matches(current, by, wanted)) continue
    if (current === node) return index
    index += 1
  }
  return 0
}

/** 节点 -> Target；index 由整棵树重新计算（同文本/同 id 的第几个）。 */
export function targetForNode(
  tree: InspectorTree,
  node: HierarchyNode,
  by: SelectorBy,
  value?: string,
): Target {
  const chosen = value ?? valueOf(node, by)
  return { by: by as TargetBy, value: chosen, index: matchIndex(tree, node, by, chosen) }
}

/** 拾取推荐：先找最深层「有可读文本」的节点，再找可点击节点，最后退到任意可选节点。 */
export function recommendNode(chain: InspectorNode[]): InspectorNode | null {
  const usable = chain.filter((item) => item.node.visible && selectorsOf(item.node).length > 0)
  if (usable.length === 0) return null
  const readable = usable.filter((item) => {
    const text = String(item.node.text ?? '').trim()
    const desc = String(item.node.content_desc ?? '').trim()
    return Boolean(text || desc)
  })
  const clickable = usable.filter((item) => item.node.clickable)
  const pool = readable.length > 0 ? readable : clickable.length > 0 ? clickable : usable
  return pool[pool.length - 1]
}

// ---------------------------------------------------------------- 展示

export function shortClass(class_name: string): string {
  const name = String(class_name ?? '').trim()
  if (!name) return 'node'
  const short = name.split('.').pop() ?? name
  return short || name
}

/** 树行 / tooltip 的短标题：`[Button] 登录 #btn_login`。 */
export function labelOf(node: HierarchyNode, maxLength = 64): string {
  const parts: string[] = [`[${shortClass(node.class_name)}]`]
  const text = String(node.text ?? '').trim()
  const desc = String(node.content_desc ?? '').trim()
  const id =
    String(node.resource_id ?? '')
      .trim()
      .split('/')
      .pop() ?? ''
  if (text) parts.push(text)
  else if (desc) parts.push(`~${desc}`)
  if (id) parts.push(`#${id}`)
  const label = parts.join(' ')
  return label.length > maxLength ? `${label.slice(0, maxLength - 1)}…` : label
}

export function boundsText(node: HierarchyNode): string {
  const [x1, y1, x2, y2] = boundsOf(node)
  return `[${x1},${y1}][${x2},${y2}]`
}

/** 浏览模式的「复制选择器」文本：沿用层级抽屉原有优先级（resource_id → text → content_desc → class_name）。 */
export function selectorText(node: HierarchyNode): string {
  const id = canonicalResourceId(node.resource_id)
  if (id) return `resource_id=${id}`
  const text = String(node.text ?? '').trim()
  if (text) return `text=${text}`
  const desc = String(node.content_desc ?? '').trim()
  if (desc) return `content_desc=${desc}`
  return `class_name=${String(node.class_name ?? '').trim()}`
}

export function centerOf(node: HierarchyNode): { x: number; y: number } {
  const [x1, y1, x2, y2] = boundsOf(node)
  return { x: Math.round((x1 + x2) / 2), y: Math.round((y1 + y2) / 2) }
}

/** 深度色：图中描边、树行色条、拾取链三处共用，保证「同层同色」。 */
const DEPTH_HUES = [205, 145, 32, 275, 330, 178, 96, 248, 12, 300]

export function depthColor(depth: number): string {
  const hue = DEPTH_HUES[((depth % DEPTH_HUES.length) + DEPTH_HUES.length) % DEPTH_HUES.length]
  return `hsl(${hue} 68% 55%)`
}

// ---------------------------------------------------------------- 悬停信息 / 浮层定位

/** 悬停信息卡的一行（label 在左、value 在右）。 */
export interface TipRow {
  label: string
  value: string
}

/** 节点能力标记：可点击 · 禁用 · 不可见；都没有时是「静态节点」。 */
export function flagsOf(node: HierarchyNode): string {
  const flags: string[] = []
  if (node.clickable) flags.push('可点击')
  if (!node.enabled) flags.push('禁用')
  if (!node.visible) flags.push('不可见')
  return flags.length > 0 ? flags.join(' · ') : '静态节点'
}

/**
 * 悬停信息卡的内容：text / id（本地 id + 完整 id）/ desc / pkg / bounds / 序号 / 状态 / 选择器。
 * 顺序与层级面板信息卡一致；`order` 缺省时省略「序号」。
 */
export function tipRows(node: HierarchyNode, order?: number): TipRow[] {
  const rows: TipRow[] = []
  const text = String(node.text ?? '').trim()
  if (text) rows.push({ label: 'text', value: text })
  const resourceId = String(node.resource_id ?? '').trim()
  const canonicalId = canonicalResourceId(resourceId)
  if (canonicalId) {
    rows.push({ label: 'id', value: canonicalId })
    if (canonicalId !== resourceId) rows.push({ label: '完整 id', value: resourceId })
  }
  const desc = String(node.content_desc ?? '').trim()
  if (desc) rows.push({ label: 'desc', value: desc })
  const pkg = String(node.package ?? '').trim()
  if (pkg) rows.push({ label: 'pkg', value: pkg })
  rows.push({ label: 'bounds', value: boundsText(node) })
  if (order !== undefined && Number.isFinite(order)) rows.push({ label: '序号', value: `#${order}` })
  rows.push({ label: '状态', value: flagsOf(node) })
  rows.push({ label: '选择器', value: selectorText(node) })
  return rows
}

/** 悬停信息卡的像素尺寸（由组件渲染后测量）。 */
export interface TooltipSize {
  width: number
  height: number
}

/** 悬停信息卡相对容器左上角的绝对坐标。 */
export interface TooltipPosition {
  left: number
  top: number
}

/** 信息卡与指针的偏移、与容器边缘的最小留白（px）。 */
const TIP_OFFSET = 14
const TIP_MARGIN = 6

/**
 * 悬停信息卡的定位：默认在指针右下方 14px；右侧 / 下方放不下时翻转到另一侧，
 * 最后整体夹取在容器内（容器比信息卡还小时贴左上留白）。返回相对容器左上角的坐标。
 */
export function tooltipPosition(
  pointer: { clientX: number; clientY: number },
  containerRect: { left: number; top: number; width: number; height: number },
  size: TooltipSize,
): TooltipPosition {
  const width = Math.max(0, Number(size?.width) || 0)
  const height = Math.max(0, Number(size?.height) || 0)
  const pointerX = pointer.clientX - containerRect.left
  const pointerY = pointer.clientY - containerRect.top
  const maxLeft = Math.max(TIP_MARGIN, containerRect.width - width - TIP_MARGIN)
  const maxTop = Math.max(TIP_MARGIN, containerRect.height - height - TIP_MARGIN)

  let left = pointerX + TIP_OFFSET
  if (left > maxLeft) left = pointerX - width - TIP_OFFSET
  let top = pointerY + TIP_OFFSET
  if (top > maxTop) top = pointerY - height - TIP_OFFSET

  return {
    left: Math.round(Math.min(Math.max(TIP_MARGIN, left), maxLeft)),
    top: Math.round(Math.min(Math.max(TIP_MARGIN, top), maxTop)),
  }
}
