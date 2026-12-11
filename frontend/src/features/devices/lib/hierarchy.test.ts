import { describe, expect, it } from 'vitest'

import type { HierarchyNode } from '@/types/api'

import { flagsOf, nodeKind, nodeSubLabel, tipRows, tooltipPosition } from './hierarchy'

function node(overrides: Partial<HierarchyNode> = {}): HierarchyNode {
  return {
    class_name: '',
    text: '',
    resource_id: '',
    content_desc: '',
    package: '',
    bounds: [0, 0, 100, 100],
    clickable: false,
    enabled: true,
    visible: true,
    children: [],
    ...overrides,
  }
}

describe('nodeKind', () => {
  it('maps common Android classes to design kind labels', () => {
    expect(nodeKind(node({ class_name: 'android.widget.FrameLayout' }))).toBe('frame')
    expect(nodeKind(node({ class_name: 'android.widget.LinearLayout' }))).toBe('linear')
    expect(nodeKind(node({ class_name: 'android.widget.TextView' }))).toBe('text')
    expect(nodeKind(node({ class_name: 'android.widget.EditText' }))).toBe('input')
    expect(nodeKind(node({ class_name: 'android.widget.ImageView' }))).toBe('img')
    expect(nodeKind(node({ class_name: 'androidx.recyclerview.widget.RecyclerView' }))).toBe('recycler')
    expect(nodeKind(node({ class_name: 'android.widget.Button' }))).toBe('button')
  })

  it('falls back to the lower-case short class for unknown classes', () => {
    expect(nodeKind(node({ class_name: 'com.example.CustomThing' }))).toBe('customthing')
    expect(nodeKind(node({ class_name: '' }))).toBe('node')
  })
})

describe('nodeSubLabel', () => {
  it('prefers text, then content description, then resource id', () => {
    expect(nodeSubLabel(node({ text: '登录' }))).toBe('「登录」')
    expect(nodeSubLabel(node({ content_desc: '关闭按钮' }))).toBe('「关闭按钮」')
    expect(nodeSubLabel(node({ resource_id: 'com.demo:id/btn_login' }))).toBe('id/btn_login')
  })

  it('returns an empty string when there is no readable attribute', () => {
    expect(nodeSubLabel(node())).toBe('')
    expect(nodeSubLabel(node({ text: '   ' }))).toBe('')
  })

  it('truncates long labels', () => {
    const label = nodeSubLabel(node({ text: '这是一段非常长的节点文本，用来验证截断行为' }), 12)
    expect(label.length).toBe(12)
    expect(label.endsWith('…')).toBe(true)
  })
})

describe('flagsOf', () => {
  it('joins clickable / disabled / invisible flags with a middle dot', () => {
    expect(flagsOf(node({ clickable: true }))).toBe('可点击')
    expect(flagsOf(node({ clickable: true, enabled: false }))).toBe('可点击 · 禁用')
    expect(flagsOf(node({ enabled: false, visible: false }))).toBe('禁用 · 不可见')
  })

  it('falls back to 静态节点 when the node has no interactive flag', () => {
    expect(flagsOf(node())).toBe('静态节点')
  })
})

describe('tipRows', () => {
  it('lists text / id / full id / desc / pkg / bounds / order / flags / selector', () => {
    const rows = tipRows(
      node({
        text: '登录',
        resource_id: 'com.demo:id/btn_login',
        content_desc: '提交',
        package: 'com.demo',
        clickable: true,
      }),
      3,
    )
    expect(rows.map((row) => row.label)).toEqual([
      'text',
      'id',
      '完整 id',
      'desc',
      'pkg',
      'bounds',
      '序号',
      '状态',
      '选择器',
    ])
    expect(rows.map((row) => row.value)).toEqual([
      '登录',
      'btn_login',
      'com.demo:id/btn_login',
      '提交',
      'com.demo',
      '[0,0][100,100]',
      '#3',
      '可点击',
      'resource_id=btn_login',
    ])
  })

  it('keeps system resource ids intact and skips the duplicate full id row', () => {
    const rows = tipRows(node({ resource_id: 'android:id/clean' }))
    expect(rows.find((row) => row.label === 'id')?.value).toBe('android:id/clean')
    expect(rows.some((row) => row.label === '完整 id')).toBe(false)
  })

  it('always 渲染 bounds / 状态 / 选择器，序号按需出现', () => {
    const rows = tipRows(node())
    expect(rows.map((row) => row.label)).toEqual(['bounds', '状态', '选择器'])
    expect(rows[2]?.value).toBe('class_name=')

    const withOrder = tipRows(node({ class_name: 'android.widget.Button' }), 0)
    expect(withOrder.map((row) => row.label)).toContain('序号')
    expect(withOrder.find((row) => row.label === '序号')?.value).toBe('#0')
    expect(withOrder[withOrder.length - 1]?.value).toBe('class_name=android.widget.Button')
  })
})

describe('tooltipPosition', () => {
  const containerRect = { left: 100, top: 50, width: 400, height: 300 }
  const size = { width: 100, height: 40 }

  it('places the tooltip to the bottom-right of the pointer by default', () => {
    expect(tooltipPosition({ clientX: 120, clientY: 80 }, containerRect, size)).toEqual({
      left: 34,
      top: 44,
    })
  })

  it('flips to the left / above when the pointer is near the right / bottom edge', () => {
    expect(tooltipPosition({ clientX: 480, clientY: 340 }, containerRect, size)).toEqual({
      left: 266,
      top: 236,
    })
  })

  it('clamps inside the container for pointers outside the top-left corner', () => {
    expect(tooltipPosition({ clientX: 90, clientY: 40 }, containerRect, size)).toEqual({
      left: 6,
      top: 6,
    })
  })

  it('falls back to the margin when the container is smaller than the tooltip', () => {
    expect(
      tooltipPosition({ clientX: 120, clientY: 80 }, { left: 100, top: 50, width: 50, height: 20 }, size),
    ).toEqual({ left: 6, top: 6 })
  })

  it('supports a not-yet-measured size of 0', () => {
    expect(tooltipPosition({ clientX: 300, clientY: 200 }, containerRect, { width: 0, height: 0 })).toEqual({
      left: 214,
      top: 164,
    })
  })
})
