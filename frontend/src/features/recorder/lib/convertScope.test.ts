import { describe, expect, it } from 'vitest'

import {
  defaultRange,
  defaultScriptName,
  scopeCount,
  scopeIsValid,
  scopeRequest,
  scopeSummary,
  type ConvertScope,
} from './convertScope'

const events = [{ seq: 1 }, { seq: 2 }, { seq: 3 }, { seq: 9 }, { seq: 10 }]
const selected = [{ seq: 2 }, { seq: 9 }]

function scope(kind: ConvertScope['kind'], seqFrom = 1, seqTo = 10): ConvertScope {
  return { kind, seqFrom, seqTo }
}

describe('convert scope', () => {
  it('derives the default range from loaded events', () => {
    expect(defaultRange([])).toEqual({ from: 1, to: 1 })
    expect(defaultRange(events)).toEqual({ from: 1, to: 10 })
  })

  it('counts all / selected / range nodes', () => {
    const context = { events, selectedEvents: selected, total: 20 }
    expect(scopeCount(scope('all'), context)).toBe(20)
    expect(scopeCount(scope('selected'), context)).toBe(2)
    expect(scopeCount(scope('range', 1, 3), context)).toBe(3)
    expect(scopeCount(scope('range', 1, 3), { ...context, total: 5 })).toBe(3)
    expect(scopeCount(scope('range', 4, 8), context)).toBe(0)
    expect(scopeCount(scope('range', 5, 2), context)).toBe(0)
  })

  it('builds the request payload for each scope', () => {
    expect(scopeRequest(scope('all'), selected)).toEqual({})
    expect(scopeRequest(scope('selected'), [{ seq: 9 }, { seq: 2 }, { seq: 2 }])).toEqual({
      include_seqs: [2, 9],
    })
    expect(scopeRequest(scope('range', 3, 8), selected)).toEqual({ seq_from: 3, seq_to: 8 })
  })

  it('validates empty and inverted scopes', () => {
    expect(scopeIsValid(scope('all'), 3)).toBe(true)
    expect(scopeIsValid(scope('all'), 0)).toBe(false)
    expect(scopeIsValid(scope('selected'), 0)).toBe(false)
    expect(scopeIsValid(scope('range', 3, 2), 1)).toBe(false)
    expect(scopeIsValid(scope('range', 1, 10), 0)).toBe(false)
    expect(scopeIsValid(scope('range', Number.NaN, 10), 3)).toBe(false)
  })

  it('summarizes the scope and names split scripts', () => {
    expect(scopeSummary(scope('all'), 20)).toBe('共 20 个节点')
    expect(scopeSummary(scope('selected'), 2)).toBe('已选中 2 个节点')
    expect(scopeSummary(scope('range', 1, 10), 10)).toBe('seq 1–10 · 10 个节点')
    expect(defaultScriptName('录制 1', scope('all'), 20)).toBe('录制 1 脚本')
    expect(defaultScriptName('录制 1', scope('selected'), 2)).toBe('录制 1 #2个节点')
    expect(defaultScriptName('录制 1', scope('range', 1, 10), 10)).toBe('录制 1 #1-10')
    expect(defaultScriptName('  ', scope('all'), 1)).toBe('录制 脚本')
  })
})
