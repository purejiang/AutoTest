import { describe, expect, it } from 'vitest'

import {
  buildToken,
  collectUsedVariables,
  declaredVariables,
  diffOverrides,
  findUnresolvedReferences,
  findVariableCycle,
  insertToken,
  loadRememberedRunVars,
  mergeVariableValues,
  missingVariables,
  parseVariableNames,
  resolveVariables,
  saveRememberedRunVars,
  clearRememberedRunVars,
  tokenizeVariables,
  validVariableName,
} from './scriptVars'

describe('parseVariableNames', () => {
  it('extracts names, trims spaces and de-duplicates preserving order', () => {
    expect(parseVariableNames('{{a}} {{ b }} {{a}} {{c.d}}')).toEqual(['a', 'b', 'c.d'])
    expect(parseVariableNames('no vars here')).toEqual([])
    expect(parseVariableNames('{{bad name}}')).toEqual([])
  })
})

describe('collectUsedVariables', () => {
  it('walks nested objects/arrays and returns sorted unique names', () => {
    const data = {
      text: '{{b}}',
      list: ['{{a}}', { nested: '{{b}}', n: 3 }],
      when: { condition: { text: '{{c}}' } },
    }
    expect(collectUsedVariables(data)).toEqual(['a', 'b', 'c'])
  })

  it('returns empty for non-string JSON', () => {
    expect(collectUsedVariables({ a: 1, b: true, c: null })).toEqual([])
  })
})

describe('variable helpers', () => {
  it('validates names with the same charset as the backend', () => {
    expect(validVariableName('user.name-1_x')).toBe(true)
    expect(validVariableName('user name')).toBe(false)
    expect(validVariableName('')).toBe(false)
  })

  it('normalizes declared variables to strings only', () => {
    expect(declaredVariables({ a: '1', b: 2, c: 'x' })).toEqual({ a: '1', c: 'x' })
    expect(declaredVariables(null)).toEqual({})
  })

  it('finds missing and merges overrides', () => {
    expect(missingVariables({ a: '' }, ['a', 'b'])).toEqual(['b'])
    expect(mergeVariableValues({ a: '1' }, { a: '2', b: '3' })).toEqual({ a: '2', b: '3' })
  })

  it('only keeps real overrides', () => {
    expect(diffOverrides({ a: '1' }, { a: '1', b: '2', c: '' })).toEqual({ b: '2', c: '' })
  })
})

describe('insertToken', () => {
  it('builds the token', () => {
    expect(buildToken('user')).toBe('{{user}}')
  })

  it('inserts at a selection and places the caret after the token', () => {
    expect(insertToken('hello', 'x', 2, 4)).toEqual({ text: 'he{{x}}o', caret: 7 })
  })

  it('clamps out-of-range selection and swaps reversed ranges', () => {
    expect(insertToken('abc', 'v', 10, 20)).toEqual({ text: 'abc{{v}}', caret: 8 })
    expect(insertToken('abc', 'v', 2, 1)).toEqual({ text: 'a{{v}}c', caret: 6 })
  })

  it('appends when no selection is given', () => {
    expect(insertToken('abc', 'v')).toEqual({ text: 'abc{{v}}', caret: 8 })
  })
})

describe('remembered run vars', () => {
  it('saves / loads / clears per script id', () => {
    saveRememberedRunVars('s1', { a: '1' })
    expect(loadRememberedRunVars('s1')).toEqual({ a: '1' })
    clearRememberedRunVars('s1')
    expect(loadRememberedRunVars('s1')).toEqual({})
  })

  it('removes storage when there is no override', () => {
    saveRememberedRunVars('s2', { a: '1' })
    saveRememberedRunVars('s2', {})
    expect(loadRememberedRunVars('s2')).toEqual({})
  })

  it('ignores blank ids', () => {
    expect(loadRememberedRunVars('')).toEqual({})
    expect(() => saveRememberedRunVars('', { a: '1' })).not.toThrow()
  })
})


describe('findVariableCycle', () => {
  it('detects self references and multi-variable cycles', () => {
    expect(findVariableCycle({ name: '{{name}}' })).toEqual(['name', 'name'])
    expect(findVariableCycle({ a: '{{b}}', b: '{{a}}' })).toEqual(['a', 'b', 'a'])
    expect(findVariableCycle({ a: 'x', b: '{{a}}/y' })).toBeNull()
    expect(findVariableCycle({ a: '{{unknown}}' })).toBeNull()
  })
})

describe('tokenizeVariables', () => {
  it('finds embedded and repeated tokens with positions', () => {
    expect(tokenizeVariables('nice {{A}}!')).toEqual([
      { start: 5, end: 10, name: 'A', raw: '{{A}}' },
    ])
    expect(tokenizeVariables('{{ A }}{{root.b}}').map((item) => item.name)).toEqual(['A', 'root.b'])
  })
})

describe('resolveVariables', () => {
  it('supports embedded references and multiple tokens', () => {
    const resolved = resolveVariables({ B: 'nice {{A}}', C: '{{B}}/{{A}}' }, { A: 'great' })
    expect(resolved.values).toEqual({ B: 'nice great', C: 'nice great/great' })
    expect(resolved.cycle).toBeNull()
    expect(resolved.unresolved).toEqual([])
  })

  it('resolves strings with surrounding text and whitespace in braces', () => {
    expect(resolveVariables({ value: 'x {{ A }} y' }, { A: '1' }).values.value).toBe('x 1 y')
  })

  it('keeps unknown literals and reports them', () => {
    const resolved = resolveVariables({ value: 'nice {{nope}}' })
    expect(resolved.values.value).toBe('nice {{nope}}')
    expect(resolved.unresolved).toEqual([{ name: 'value', ref: 'nope' }])
  })

  it('detects cycles and keeps a literal', () => {
    const resolved = resolveVariables({ a: '{{a}}' })
    expect(resolved.values.a).toBe('{{a}}')
    expect(resolved.cycle).toEqual(['a', 'a'])
  })

  it('lets the table shadow the outer scope', () => {
    const resolved = resolveVariables({ a: '{{b}}', b: 'table' }, { b: 'root' })
    expect(resolved.values.a).toBe('table')
  })

  it('resolves references between outer root variables', () => {
    const resolved = resolveVariables({ a: '{{root.base}}/x' }, { 'root.base': 'alice' })
    expect(resolved.values.a).toBe('alice/x')
  })
})

describe('findUnresolvedReferences', () => {
  it('respects the outer scope', () => {
    expect(findUnresolvedReferences({ a: '{{root.x}}' }, { 'root.x': '1' })).toEqual([])
    expect(findUnresolvedReferences({ a: '{{root.x}}' }, {})).toEqual([
      { name: 'a', ref: 'root.x' },
    ])
  })
})
