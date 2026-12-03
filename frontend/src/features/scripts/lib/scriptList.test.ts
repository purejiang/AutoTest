import { describe, expect, it } from 'vitest'

import type { Script } from '@/types/api'

import { averageDurationsByScript, filterScriptsBySource, scriptMetaText } from './scriptList'

function makeScript(partial: Partial<Script>): Script {
  return {
    id: 's1',
    name: '脚本',
    notes: '',
    source: 'manual',
    schema_version: 3,
    data: { name: '脚本', notes: '', settings: {}, variables: {}, steps: [] } as never,
    created_at: null,
    updated_at: null,
    ...partial,
  }
}

describe('filterScriptsBySource', () => {
  const scripts = [
    makeScript({ id: 'manual-1', source: 'manual' }),
    makeScript({ id: 'mirror-1', source: 'mirror' }),
    makeScript({ id: 'physical-1', source: 'physical' }),
    makeScript({ id: 'imported-1', source: 'imported' }),
    makeScript({ id: 'restored-1', source: 'restored' }),
  ]

  it('returns a copy of every script for 全部', () => {
    const result = filterScriptsBySource(scripts, 'all')
    expect(result.map((script) => script.id)).toEqual(scripts.map((script) => script.id))
    expect(result).not.toBe(scripts)
  })

  it('filters by each concrete source value', () => {
    expect(filterScriptsBySource(scripts, 'mirror').map((script) => script.id)).toEqual(['mirror-1'])
    expect(filterScriptsBySource(scripts, 'physical').map((script) => script.id)).toEqual([
      'physical-1',
    ])
    expect(filterScriptsBySource(scripts, 'restored').map((script) => script.id)).toEqual([
      'restored-1',
    ])
  })

  it('does not match unknown source when a concrete filter is active', () => {
    const mixed = [...scripts, makeScript({ id: 'unknown-1', source: undefined as never })]
    expect(filterScriptsBySource(mixed, 'imported').map((script) => script.id)).toEqual([
      'imported-1',
    ])
  })
})

describe('scriptMetaText', () => {
  it('summarises steps / variables / sub-scripts', () => {
    const script = makeScript({
      step_count: 3,
      data: {
        steps: [
          { id: 's1', type: 'click' },
          { id: 's2', type: 'sub_script' },
          { id: 's3', type: 'wait' },
        ],
        variables: { account: '', password: '' },
      } as never,
    })
    expect(scriptMetaText(script)).toBe('3 步 · 2 变量 · 子脚本 1')
  })

  it('falls back to data.steps and says 无变量 when empty', () => {
    const script = makeScript({
      step_count: undefined,
      data: { steps: [{ id: 's1', type: 'click' }], variables: {} } as never,
    })
    expect(scriptMetaText(script)).toBe('1 步 · 无变量')
  })
})

describe('averageDurationsByScript', () => {
  it('averages per script from summary / timestamps and dedupes run ids', () => {
    const averages = averageDurationsByScript([
      { id: 1, script_id: 'a', summary: { duration_ms: 1000 } },
      { id: 2, script_id: 'a', summary: { duration_ms: 3000 } },
      // 与 id=2 重复（last_run 兜底传入时会出现），不应重复计权
      { id: 2, script_id: 'a', summary: { duration_ms: 3000 } },
      {
        id: 3,
        script_id: 'b',
        started_at: '2026-01-01T00:00:00+08:00',
        ended_at: '2026-01-01T00:00:02+08:00',
      },
      // 没有耗时的运行（未结束 / 缺 summary）不计入
      { id: 4, script_id: 'b' },
    ])

    expect(averages).toEqual({ a: 2000, b: 2000 })
  })

  it('returns an empty map when there is no duration data', () => {
    expect(averageDurationsByScript([{ id: 1, script_id: 'a', summary: null }])).toEqual({})
  })
})