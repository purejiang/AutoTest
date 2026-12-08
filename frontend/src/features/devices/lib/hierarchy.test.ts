import { describe, expect, it } from 'vitest'

import type { HierarchyNode } from '@/types/api'

import { nodeKind, nodeSubLabel } from './hierarchy'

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
