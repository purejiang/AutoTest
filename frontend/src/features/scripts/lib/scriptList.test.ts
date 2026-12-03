import { describe, expect, it } from 'vitest'

import type { Script } from '@/types/api'

import {
  averageDurationsByScript,
  averageStepCount,
  countRunsToday,
  filterScriptsByRunResult,
  filterScriptsBySource,
  findSubScriptReferenceHint,
  formatDurationShort,
  formatRunTimestamp,
  runPassRate,
  runResultCounts,
  scriptMetaText,
  scriptRunResultBucket,
} from './scriptList'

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

describe('运行结果筛选', () => {
  const scripts = [
    makeScript({ id: 'ok', last_run: { status: 'done' } as never }),
    makeScript({ id: 'part', last_run: { status: 'partial' } as never }),
    makeScript({ id: 'fail', last_run: { status: 'failed' } as never }),
    makeScript({ id: 'never', last_run: null }),
    makeScript({ id: 'running', last_run: { status: 'running' } as never }),
  ]

  it('把最近运行归桶并统计 chips 数量', () => {
    expect(scriptRunResultBucket(null)).toBe('draft')
    expect(scriptRunResultBucket({ status: 'done' })).toBe('success')
    expect(scriptRunResultBucket({ status: 'partial' })).toBe('partial')
    expect(scriptRunResultBucket({ status: 'stopped' })).toBe('failed')
    expect(scriptRunResultBucket({ status: 'running' })).toBeNull()
    expect(runResultCounts(scripts)).toEqual({
      all: 5,
      success: 1,
      partial: 1,
      failed: 1,
      draft: 1,
    })
  })

  it('当前页按结果过滤，草稿 = 从未运行', () => {
    expect(filterScriptsByRunResult(scripts, 'all')).toHaveLength(5)
    expect(filterScriptsByRunResult(scripts, 'success').map((script) => script.id)).toEqual(['ok'])
    expect(filterScriptsByRunResult(scripts, 'draft').map((script) => script.id)).toEqual(['never'])
  })
})

describe('列表/页头格式化', () => {
  const now = new Date(2026, 11, 3, 20, 41)

  it('最近运行时间用 今天 / 昨天 / MM-DD', () => {
    expect(formatRunTimestamp(new Date(2026, 11, 3, 9, 42).toISOString(), now)).toBe('今天 09:42')
    expect(formatRunTimestamp(new Date(2026, 11, 3, 20, 39).toISOString(), now)).toBe('2 分钟前')
    expect(formatRunTimestamp(new Date(2026, 11, 3, 20, 41).toISOString(), now)).toBe('刚刚')
    expect(formatRunTimestamp(new Date(2026, 11, 2, 18, 5).toISOString(), now)).toBe('昨天 18:05')
    expect(formatRunTimestamp(new Date(2026, 10, 30, 20, 10).toISOString(), now)).toBe('11-30 20:10')
    expect(formatRunTimestamp(null, now)).toBe('—')
  })

  it('耗时用 52s / 2m 18s', () => {
    expect(formatDurationShort(52_000)).toBe('52s')
    expect(formatDurationShort(138_000)).toBe('2m 18s')
    expect(formatDurationShort(3_720_000)).toBe('1h 02m')
    expect(formatDurationShort(null)).toBe('—')
  })

  it('聚合页头 meta：今日次数 / 平均步数 / 通过率', () => {
    const scripts = [
      makeScript({ step_count: 4, data: { steps: [] } as never }),
      makeScript({ step_count: 8, data: { steps: [] } as never }),
    ]
    expect(averageStepCount(scripts)).toBe(6)
    const runs = [
      { created_at: new Date(2026, 11, 3, 9, 0).toISOString(), status: 'done' },
      { created_at: new Date(2026, 11, 3, 10, 0).toISOString(), status: 'failed' },
      { created_at: new Date(2026, 11, 1, 10, 0).toISOString(), status: 'done' },
      { created_at: null, status: 'running' },
    ]
    expect(countRunsToday(runs, now)).toBe(2)
    expect(runPassRate(runs)).toBe(67)
  })
})

describe('子脚本联动提示', () => {
  it('找到当前页里的父子脚本引用', () => {
    const parent = makeScript({
      id: 'parent',
      name: '下单主流程',
      data: {
        steps: [{ id: 's1', type: 'sub_script', params: { script_id: 'child' } }],
        variables: {},
      } as never,
    })
    const child = makeScript({ id: 'child', name: '清空购物车' })
    expect(findSubScriptReferenceHint([parent, child])).toContain('「下单主流程」引用了子脚本「清空购物车」')
    expect(findSubScriptReferenceHint([child])).toBeNull()
  })
})
