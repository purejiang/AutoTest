import { describe, expect, it } from 'vitest'

import type { HierarchyNode } from '@/types/api'

import { buildInspectorTree } from './hierarchy'
import { formatXml, rawXmlForNode, rebuildXmlForNode, selectedXmlForNode, xmlHighlightHtml } from './rawXml'

function node(overrides: Partial<HierarchyNode> = {}): HierarchyNode {
  return {
    class_name: '',
    text: '',
    resource_id: '',
    content_desc: '',
    package: 'com.demo',
    bounds: [0, 0, 100, 100],
    clickable: false,
    enabled: true,
    visible: true,
    children: [],
    ...overrides,
  }
}

const RAW_XML = [
  '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>',
  '<hierarchy rotation="0">',
  '<node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.demo" content-desc="" checkable="false" clickable="false" enabled="true" visible-to-user="true" bounds="[0,0][1080,2400]">',
  '<node index="0" text="" resource-id="form" class="android.widget.LinearLayout" package="com.demo" content-desc="" checkable="false" clickable="false" enabled="true" visible-to-user="true" bounds="[0,0][1080,1200]">',
  '<node index="0" text="登录" resource-id="btn_login" class="android.widget.Button" package="com.demo" content-desc="" checkable="false" clickable="true" enabled="true" visible-to-user="true" bounds="[100,200][300,260]" />',
  '</node>',
  '</node>',
  '</hierarchy>',
].join('')

const tree = buildInspectorTree(
  node({
    class_name: 'android.widget.FrameLayout',
    bounds: [0, 0, 1080, 2400],
    children: [
      node({
        class_name: 'android.widget.LinearLayout',
        resource_id: 'form',
        bounds: [0, 0, 1080, 1200],
        children: [
          node({
            class_name: 'android.widget.Button',
            text: '登录',
            resource_id: 'btn_login',
            clickable: true,
            bounds: [100, 200, 300, 260],
          }),
        ],
      }),
    ],
  }),
)

describe('rawXmlForNode', () => {
  it('extracts the selected node subtree with all original attributes', () => {
    const xml = rawXmlForNode(RAW_XML, tree, tree.flat[2])
    expect(xml).toBeTruthy()
    expect(xml).toContain('class="android.widget.Button"')
    // 精简树里没有的属性也保留：证明是原始 XML 而不是重建结果。
    expect(xml).toContain('checkable="false"')
    expect(xml).toContain('bounds="[100,200][300,260]"')
    expect(xml).not.toContain('LinearLayout')
    expect(xml).not.toContain('<hierarchy')
  })

  it('returns the whole raw document when the topmost root node is selected', () => {
    expect(rawXmlForNode(RAW_XML, tree, tree.flat[0])).toBe(RAW_XML)
  })

  it('maps nodes under a synthetic multi-window root to their own <node> elements', () => {
    const raw = [
      '<hierarchy rotation="0">',
      '<node index="0" text="A" class="android.widget.FrameLayout" bounds="[0,0][1080,2400]" />',
      '<node index="1" text="B" class="android.widget.FrameLayout" bounds="[0,0][1080,2400]" />',
      '</hierarchy>',
    ].join('')
    const multiTree = buildInspectorTree(
      node({
        class_name: 'hierarchy',
        children: [
          node({ class_name: 'android.widget.FrameLayout', text: 'A' }),
          node({ class_name: 'android.widget.FrameLayout', text: 'B' }),
        ],
      }),
    )
    expect(rawXmlForNode(raw, multiTree, multiTree.flat[0])).toBe(raw)
    expect(rawXmlForNode(raw, multiTree, multiTree.flat[1])).toContain('text="A"')
    expect(rawXmlForNode(raw, multiTree, multiTree.flat[2])).toContain('text="B"')
  })

  it('returns null when raw xml is missing, malformed or out of sync with the tree', () => {
    expect(rawXmlForNode(null, tree, tree.flat[1])).toBeNull()
    expect(rawXmlForNode('', tree, tree.flat[1])).toBeNull()
    expect(rawXmlForNode('<hierarchy />', tree, tree.flat[1])).toBeNull()
    expect(rawXmlForNode('<not-closed', tree, tree.flat[1])).toBeNull()
    expect(rawXmlForNode('<other-root />', tree, tree.flat[1])).toBeNull()
  })
})

describe('rebuildXmlForNode', () => {
  it('rebuilds a selected node from the simplified tree with escaped attributes', () => {
    const oddTree = buildInspectorTree(
      node({
        class_name: 'android.widget.Button',
        text: 'a & "b" <c>',
        resource_id: 'btn',
        clickable: true,
        bounds: [10, 20, 30, 40],
      }),
    )
    const xml = rebuildXmlForNode(oddTree, oddTree.flat[0])
    expect(xml).toContain('<hierarchy rotation="0">')
    expect(xml).toContain('text="a &amp; &quot;b&quot; &lt;c&gt;"')
    expect(xml).toContain('resource-id="btn"')
    expect(xml).toContain('clickable="true"')
    expect(xml).toContain('bounds="[10,20][30,40]"')
  })

  it('keeps child index within its parent when rebuilding a non-root node', () => {
    const xml = rebuildXmlForNode(tree, tree.flat[2])
    expect(xml.startsWith('<node ')).toBe(true)
    expect(xml).toContain('index="0"')
    expect(xml).not.toContain('<hierarchy')
  })
})

describe('selectedXmlForNode', () => {
  it('prefers raw xml for the selected element and formats it', () => {
    const result = selectedXmlForNode(RAW_XML, tree, tree.flat[2])
    expect(result?.source).toBe('raw')
    // 属性按宽度整项折行（64 列）：完整属性换行、续行缩进一级，不拆断单个属性。
    expect(result?.xml.split('\n')).toEqual([
      '<node index="0" text="登录" resource-id="btn_login"',
      '  class="android.widget.Button" package="com.demo"',
      '  content-desc="" checkable="false" clickable="true"',
      '  enabled="true" visible-to-user="true"',
      '  bounds="[100,200][300,260]" />',
    ])
  })

  it('falls back to rebuilt xml when raw xml is unavailable', () => {
    const result = selectedXmlForNode(null, tree, tree.flat[2])
    expect(result?.source).toBe('rebuilt')
    expect(result?.xml).toContain('class="android.widget.Button"')
    expect(result?.xml).toContain('text="登录"')
    expect(result?.xml).not.toContain('<hierarchy')

    const rootResult = selectedXmlForNode(null, tree, tree.flat[0])
    expect(rootResult?.xml).toContain('<hierarchy rotation="0">')
    expect(rootResult?.xml).toContain('android.widget.FrameLayout')
  })

  it('returns null when nothing is selected', () => {
    expect(selectedXmlForNode(RAW_XML, tree, null)).toBeNull()
  })
})

describe('formatXml', () => {
  it('indents nested tags without breaking attributes that contain >', () => {
    expect(formatXml('<a><b x="1 > 0" /><c>t</c></a>')).toBe(
      ['<a>', '  <b x="1 > 0" />', '  <c>', '    t', '  </c>', '</a>'].join('\n'),
    )
  })

  it('keeps the xml declaration on its own line', () => {
    const formatted = formatXml(RAW_XML)
    expect(formatted.split('\n')[0]).toBe('<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>')
    expect(formatted).toContain('  <node index="0" text="" resource-id=""\n')
    expect(formatted).toContain('    class="android.widget.FrameLayout" package="com.demo"')
  })

  it('wraps attributes by width with whole attributes and keeps short tags inline', () => {
    const formatted = formatXml(
      '<node index="0" text="x" resource-id="btn_login" class="android.widget.Button" package="com.demo" bounds="[0,0][100,100]" />',
    )
    expect(formatted).toBe(
      [
        '<node index="0" text="x" resource-id="btn_login"',
        '  class="android.widget.Button" package="com.demo"',
        '  bounds="[0,0][100,100]" />',
      ].join('\n'),
    )
    for (const line of formatted.split('\n')) expect(line.length).toBeLessThanOrEqual(64)
    expect(formatXml('<hierarchy rotation="0"><node text="x" /></hierarchy>')).toBe(
      ['<hierarchy rotation="0">', '  <node text="x" />', '</hierarchy>'].join('\n'),
    )
  })
})

describe('xmlHighlightHtml', () => {
  it('colors tag / attribute / value tokens and escapes markup', () => {
    const html = xmlHighlightHtml(
      [
        '<?xml version="1.0" encoding="UTF-8" ?>',
        '<hierarchy rotation="0">',
        '  <node index="0" text="a > b" />',
        '</hierarchy>',
      ].join('\n'),
    )
    expect(html).toContain('<span class="xml-decl">')
    expect(html).toContain('<span class="xml-tag">hierarchy</span>')
    expect(html).toContain('<span class="xml-attr">rotation</span>')
    expect(html).toContain('<span class="xml-val">&quot;0&quot;</span>')
    expect(html).toContain('<span class="xml-tag">node</span>')
    expect(html).toContain('<span class="xml-val">&quot;a &gt; b&quot;</span>')
    expect(html).toContain('<span class="xml-punct">&lt;/</span><span class="xml-tag">hierarchy</span>')
    // 原文里的 < 不会直接输出成标签
    expect(html).not.toContain('<node')
  })

  it('highlights attributes on wrapped continuation lines', () => {
    const html = xmlHighlightHtml(formatXml(RAW_XML))
    // 折行后的续行（class / package 等）同样要按属性名 / 属性值着色，不能整行继承基础色。
    expect(html).toContain(
      '<span class="xml-attr">class</span><span class="xml-punct">=</span><span class="xml-val">&quot;android.widget.Button&quot;</span>',
    )
    expect(html).toContain(
      '<span class="xml-attr">package</span><span class="xml-punct">=</span><span class="xml-val">&quot;com.demo&quot;</span>',
    )
    // 换行和缩进保留在属性之间
    expect(/\n\s+<span class="xml-attr">/.test(html)).toBe(true)
  })

  it('falls back to escaped plain text for very large documents', () => {
    const huge = `<node text="${'x'.repeat(170_000)}" />`
    const html = xmlHighlightHtml(huge)
    expect(html).not.toContain('<span')
    expect(html.startsWith('&lt;node text=&quot;')).toBe(true)
  })
})
