import { describe, expect, it } from 'vitest'

import { selectionState, toggleAllSelection, toggleSelection } from './selection'

describe('selectionState', () => {
  it('reports none / all / some for the visible page', () => {
    expect(selectionState([], [])).toBe('none')
    expect(selectionState(['a', 'b'], [])).toBe('none')
    expect(selectionState(['a', 'b'], ['a'])).toBe('some')
    expect(selectionState(['a', 'b'], ['a', 'b'])).toBe('all')
    // 额外选中项不在当前可见集合里（被筛掉）时，表头仍按「可见行全部选中」显示为 all
    expect(selectionState(['a'], ['a', 'b'])).toBe('all')
  })
})

describe('toggleSelection', () => {
  it('adds / removes ids without mutating the input', () => {
    const current = ['a']
    expect(toggleSelection(current, 'b', true)).toEqual(['a', 'b'])
    expect(toggleSelection(current, 'a', false)).toEqual([])
    expect(current).toEqual(['a'])
  })
})

describe('toggleAllSelection', () => {
  it('selects / clears only the visible rows, keeping hidden selections', () => {
    expect(toggleAllSelection(['a', 'b'], ['c'], true)).toEqual(['c', 'a', 'b'])
    expect(toggleAllSelection(['a', 'b'], ['a', 'b', 'c'], false)).toEqual(['c'])
  })
})