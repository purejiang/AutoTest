import { describe, expect, it } from 'vitest'

import { orderedSelection } from './orderedSelection'

const scripts = [
  { id: 'a', name: 'A' },
  { id: 'b', name: 'B' },
  { id: 'c', name: 'C' },
]

describe('orderedSelection', () => {
  it('按传入的勾选顺序返回，而不是列表顺序', () => {
    expect(orderedSelection(['c', 'a'], scripts).map((item) => item.id)).toEqual(['c', 'a'])
  })

  it('跳过不在列表里的残留 id（筛选/翻页后）', () => {
    expect(orderedSelection(['b', 'ghost', 'a'], scripts).map((item) => item.id)).toEqual(['b', 'a'])
  })

  it('空选择返回空数组，不重复', () => {
    expect(orderedSelection([], scripts)).toEqual([])
    expect(orderedSelection(['a', 'a'], scripts)).toHaveLength(2)
  })
})
