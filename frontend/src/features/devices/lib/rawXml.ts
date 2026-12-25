// 选中节点的 XML 展示逻辑（独立于 hierarchy.ts：这里依赖浏览器 DOMParser / XMLSerializer）。
// - rawXmlForNode：从整份 uiautomator 原始 XML 中取出选中节点对应的元素；选中最顶部根节点时返回整份文档；
// - rebuildXmlForNode：原始 XML 不可用（驱动不支持 / 与层级树不同步）时，按精简树重建该节点的 XML；
// - selectedXmlForNode：对外统一入口，返回格式化后的 XML 与来源（raw / rebuilt）。
//
// 与后端的一致性依据（backend/app/android/hierarchy.py + api/devices.py）：
// - raw=true 时后端直接用原始 XML 解析成树，所以树节点的先序顺序与 XML 文档里的 <node> 先序顺序一致；
// - parse_xml 对 <hierarchy> 下恰好一个 <node> 直接返回该节点；多个 <node>（多窗口）时返回
//   class_name="hierarchy" 的合成根，children 依次对应各 <node>；
// - to_xml_string 只保留精简树字段，重建时按同样的字段与属性顺序输出。

import type { HierarchyNode } from '@/types/api'

import type { InspectorNode, InspectorTree } from './hierarchy'
import { boundsOf } from './hierarchy'

export interface SelectedXml {
  /** 格式化后的 XML 文本（结构缩进 + 属性按宽度整项折行，只调整空白，不改标签/属性内容）。 */
  xml: string
  /** raw = 原始 dump 中对应元素；rebuilt = 原始 XML 不可用时按层级树重建。 */
  source: 'raw' | 'rebuilt'
}

function localNameOf(element: Element): string {
  const name = element.localName || element.tagName || ''
  const colon = name.indexOf(':')
  return (colon >= 0 ? name.slice(colon + 1) : name).toLowerCase()
}

function parseXmlDocument(text: string): Document | null {
  try {
    const doc = new DOMParser().parseFromString(text, 'text/xml')
    const root = doc?.documentElement
    if (!root) return null
    if (localNameOf(root) === 'parsererror') return null
    if (doc.getElementsByTagName('parsererror').length > 0) return null
    return doc
  } catch {
    return null
  }
}

/** 先序收集 XML 里的 <node> 元素（含 root 自身若为 <node>）。 */
function collectNodeElements(root: Element): Element[] {
  const out: Element[] = []
  const visit = (element: Element): void => {
    if (localNameOf(element) === 'node') out.push(element)
    for (const child of Array.from(element.children ?? [])) visit(child)
  }
  visit(root)
  return out
}

// 选中节点变化时 rawXml 不变：缓存最近一次解析结果，避免每次点击都重新解析整份 dump。
interface ParsedRaw {
  text: string
  rootTag: string
  root: Element
  nodes: Element[]
}

let rawCache: ParsedRaw | null = null

function loadRaw(text: string): ParsedRaw | null {
  if (rawCache && rawCache.text === text) return rawCache
  const doc = parseXmlDocument(text)
  if (!doc) return null
  const root = doc.documentElement
  rawCache = { text, rootTag: localNameOf(root), root, nodes: collectNodeElements(root) }
  return rawCache
}

/**
 * 取选中节点在原始 XML 中的片段：
 * - 选中根节点（order 0）→ 整份原始 XML（全局）；
 * - 其余节点 → 对应 `<node>` 元素及其整棵子树（保留原始 dump 的全部属性）；
 * - rawXml 缺失 / 解析失败 / 节点数与树不一致（两次 dump 不同步）→ null，由调用方决定是否重建。
 */
export function rawXmlForNode(
  rawXml: string | null | undefined,
  tree: InspectorTree,
  item: InspectorNode | null,
): string | null {
  if (!item) return null
  const text = String(rawXml ?? '')
    .replace(/^\ufeff/, '')
    .trim()
  if (!text) return null
  const parsed = loadRaw(text)
  if (!parsed) return null
  const { rootTag, root, nodes } = parsed
  if (rootTag !== 'node' && rootTag !== 'hierarchy') return null
  // 选中最顶部（根节点）→ 展示全局原始 XML。
  if (item.order === 0) return text

  let element: Element | undefined
  if (rootTag === 'node') {
    if (nodes.length !== tree.flat.length) return null
    element = nodes[item.order]
  } else {
    const direct = Array.from(root.children ?? []).filter((child) => localNameOf(child) === 'node')
    if (direct.length === 1) {
      // 单窗口：parse_xml 直接把唯一的 <node> 当作根节点。
      if (nodes.length !== tree.flat.length) return null
      element = nodes[item.order]
    } else {
      // 多窗口：parse_xml 合成 class_name="hierarchy" 的根，order 1.. 依次对应各 <node>。
      if (nodes.length !== tree.flat.length - 1) return null
      element = nodes[item.order - 1]
    }
  }
  if (!element) return null
  try {
    return new XMLSerializer().serializeToString(element)
  } catch {
    return null
  }
}

function escapeAttr(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 按后端 to_xml_string 的字段与顺序，把精简节点序列化成 <node> 元素。 */
export function nodeXml(node: HierarchyNode, index = 0): string {
  const [x1, y1, x2, y2] = boundsOf(node)
  const attrs = [
    `index="${index}"`,
    `text="${escapeAttr(node.text)}"`,
    `resource-id="${escapeAttr(node.resource_id)}"`,
    `class="${escapeAttr(node.class_name)}"`,
    `package="${escapeAttr(node.package)}"`,
    `content-desc="${escapeAttr(node.content_desc)}"`,
    `clickable="${node.clickable ? 'true' : 'false'}"`,
    `enabled="${node.enabled ? 'true' : 'false'}"`,
    `visible-to-user="${node.visible ? 'true' : 'false'}"`,
    `bounds="[${x1},${y1}][${x2},${y2}]"`,
  ].join(' ')
  const children = (Array.isArray(node.children) ? node.children : [])
    .map((child, childIndex) => nodeXml(child, childIndex))
    .join('')
  return children ? `<node ${attrs}>${children}</node>` : `<node ${attrs} />`
}

function siblingIndex(tree: InspectorTree, item: InspectorNode): number {
  if (!item.parentKey) return 0
  const parent = tree.flat.find((entry) => entry.key === item.parentKey)
  if (!parent) return 0
  const index = parent.children.findIndex((child) => child.key === item.key)
  return index >= 0 ? index : 0
}

/** 按精简树重建选中节点的 XML（字段对齐后端 to_xml_string）。 */
export function rebuildXmlForNode(tree: InspectorTree, item: InspectorNode): string {
  if (item.order === 0) {
    // 合成根（多窗口）：后端 to_xml_string 会把 children 直接挂在 <hierarchy> 下，不输出合成根自身。
    if (item.node.class_name === 'hierarchy') {
      const children = item.node.children.map((child, index) => nodeXml(child, index)).join('')
      return `<hierarchy rotation="0">${children}</hierarchy>`
    }
    return `<hierarchy rotation="0">${nodeXml(item.node, 0)}</hierarchy>`
  }
  return nodeXml(item.node, siblingIndex(tree, item))
}

/** 把 `name="value"` 属性串拆成单项；解析不了返回 null（调用方保留原样，不冒险改写）。 */
function splitAttributes(text: string): string[] | null {
  const attrs: string[] = []
  const pattern = /([^\s=]+)\s*=\s*("[^"]*"|'[^']*')/g
  let consumed = 0
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text))) {
    if (text.slice(consumed, match.index).trim()) return null
    attrs.push(`${match[1]}=${match[2]}`)
    consumed = pattern.lastIndex
  }
  if (consumed === 0 || text.slice(consumed).trim()) return null
  return attrs
}

/**
 * 按宽度整项折行排一个开始/自闭合标签（对齐 Prettier / IntelliJ 的 wrap-where-necessary）：
 * 属性整体换行、不拆断单个属性；续行比标签再缩进一级；最后一行带 `>` 或 ` />`。
 */
function layoutTag(token: string, depth: number, indent: string, maxWidth: number): string[] | null {
  if (!token.startsWith('<') || token.startsWith('</') || token.startsWith('<?') || token.startsWith('<!')) {
    return null
  }
  const selfClosing = token.endsWith('/>')
  const inner = token.slice(1, token.length - (selfClosing ? 2 : 1)).trim()
  const spaceIndex = inner.search(/\s/)
  if (spaceIndex < 0) return null
  const name = inner.slice(0, spaceIndex)
  const attrs = splitAttributes(inner.slice(spaceIndex + 1).trim())
  if (!attrs || attrs.length === 0) return null
  const pad = indent.repeat(depth)
  const continuation = indent.repeat(depth + 1)
  const suffix = selfClosing ? ' />' : '>'
  const lines: string[] = []
  let current = `${pad}<${name}`
  let hasAttr = false
  for (const attr of attrs) {
    const candidate = `${current} ${attr}`
    if (!hasAttr || candidate.length <= maxWidth) {
      current = candidate
      hasAttr = true
      continue
    }
    lines.push(current)
    current = `${continuation}${attr}`
    hasAttr = true
  }
  lines.push(`${current}${suffix}`)
  return lines
}

/**
 * 格式化 XML：按嵌套缩进换行；属性按宽度整项折行（默认 64 列，约等于 452px 抽屉里 10.5px 等宽字的宽度）。
 * 只调整空白，不改变标签/属性内容；uiautomator XML 没有文本节点，属性值里的 `>` 不会误判为标签结束。
 */
export function formatXml(xml: string, indent = '  ', maxWidth = 64): string {
  const text = String(xml ?? '').trim()
  if (!text) return ''
  const tokens: string[] = []
  let buffer = ''
  let quote: string | null = null
  for (const char of text) {
    if (quote) {
      buffer += char
      if (char === quote) quote = null
      continue
    }
    if (buffer.startsWith('<') && (char === '"' || char === "'")) {
      quote = char
      buffer += char
      continue
    }
    if (char === '<') {
      if (buffer.trim()) tokens.push(buffer.trim())
      buffer = '<'
      continue
    }
    buffer += char
    if (char === '>') {
      if (buffer.trim()) tokens.push(buffer.trim())
      buffer = ''
    }
  }
  if (buffer.trim()) tokens.push(buffer.trim())

  const lines: string[] = []
  let depth = 0
  for (const token of tokens) {
    if (token.startsWith('</')) {
      depth = Math.max(0, depth - 1)
      lines.push(`${indent.repeat(depth)}${token}`)
    } else if (token.startsWith('<?') || token.startsWith('<!')) {
      lines.push(`${indent.repeat(depth)}${token}`)
    } else if (token.startsWith('<')) {
      const pad = indent.repeat(depth)
      if (pad.length + token.length <= maxWidth) {
        lines.push(`${pad}${token}`)
      } else {
        const laid = layoutTag(token, depth, indent, maxWidth)
        if (laid) lines.push(...laid)
        else lines.push(`${pad}${token}`)
      }
      if (!token.endsWith('/>')) depth += 1
    } else {
      lines.push(`${indent.repeat(depth)}${token}`)
    }
  }
  return lines.join('\n')
}

// ---------------------------------------------------------------- 语法着色（原始 XML 页签用）

/** 超过该长度的 XML 不再逐 token 着色（避免整页几千个 span 卡顿），退化为纯文本。 */
const HIGHLIGHT_LIMIT = 160_000

const XML_ATTR_PATTERN = /([^\s=]+)\s*=\s*("[^"]*"|'[^']*')/g

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** 给一个完整标签（可能跨多行：属性按宽度折行后标签被拆在多行）着色，换行/缩进原样保留。 */
function highlightTag(tag: string): string {
  if (tag.startsWith('<?') || tag.startsWith('<!')) {
    return `<span class="xml-decl">${escapeHtml(tag)}</span>`
  }
  if (tag.startsWith('</')) {
    const closing = /^<\/([^\s>]+)>/.exec(tag)
    if (!closing) return escapeHtml(tag)
    return `<span class="xml-punct">&lt;/</span><span class="xml-tag">${escapeHtml(closing[1])}</span><span class="xml-punct">&gt;</span>`
  }
  const opening = /^<([^\s/>]+)/.exec(tag)
  if (!opening) return escapeHtml(tag)
  const rest = tag.slice(opening[0].length)
  let out = `<span class="xml-punct">&lt;</span><span class="xml-tag">${escapeHtml(opening[1])}</span>`
  const closeMatch = /(\s*\/?>)\s*$/.exec(rest)
  const close = closeMatch ? closeMatch[1] : ''
  const attrText = closeMatch ? rest.slice(0, closeMatch.index) : rest
  let cursor = 0
  XML_ATTR_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = XML_ATTR_PATTERN.exec(attrText))) {
    if (match.index > cursor) out += escapeHtml(attrText.slice(cursor, match.index))
    out += `<span class="xml-attr">${escapeHtml(match[1])}</span><span class="xml-punct">=</span><span class="xml-val">${escapeHtml(match[2])}</span>`
    cursor = match.index + match[0].length
  }
  if (cursor < attrText.length) out += escapeHtml(attrText.slice(cursor))
  if (close) out += `<span class="xml-punct">${escapeHtml(close)}</span>`
  return out
}

/**
 * 把格式化后的 XML 转成带语法着色的安全 HTML（所有文本都先转义）。
 * 按完整标签扫描而不是按行：折行后续行上的属性同样会着色；换行与缩进原样保留。
 * 着色只做三档：标签名、属性名、属性值；超长文档直接返回转义纯文本。
 */
export function xmlHighlightHtml(xml: string): string {
  const text = String(xml ?? '')
  if (!text) return ''
  if (text.length > HIGHLIGHT_LIMIT) return escapeHtml(text)
  let out = ''
  let index = 0
  while (index < text.length) {
    const next = text.indexOf('<', index)
    if (next < 0) {
      out += escapeHtml(text.slice(index))
      break
    }
    if (next > index) out += escapeHtml(text.slice(index, next))
    // 找到标签结束的 '>'（跳过属性值引号里的 '>'）。
    let cursor = next + 1
    let quote: string | null = null
    while (cursor < text.length) {
      const char = text[cursor]
      if (quote) {
        if (char === quote) quote = null
      } else if (char === '"' || char === "'") {
        quote = char
      } else if (char === '>') {
        break
      }
      cursor += 1
    }
    const end = Math.min(cursor + 1, text.length)
    out += highlightTag(text.slice(next, end))
    index = end
  }
  return out
}

/** 选中节点要展示的 XML：优先原始 XML，取不到时按层级树重建。未选中返回 null。 */
export function selectedXmlForNode(
  rawXml: string | null | undefined,
  tree: InspectorTree,
  item: InspectorNode | null,
): SelectedXml | null {
  if (!item) return null
  const raw = rawXmlForNode(rawXml, tree, item)
  if (raw) return { xml: formatXml(raw), source: 'raw' }
  return { xml: formatXml(rebuildXmlForNode(tree, item)), source: 'rebuilt' }
}
