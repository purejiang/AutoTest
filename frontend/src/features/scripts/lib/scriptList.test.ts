import { describe, expect, it } from 'vitest'

import type { Script } from '@/types/api'

import {
  averageDurationsByScript,
  averageStepCount,
  countRunsToday,
  displayScriptId,
  facetResultCounts,
  facetSourceCounts,
  findSubScriptReferenceHint,
  formatDurationShort,
  formatRunTimestamp,
  runPassRate,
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

describe('facets 计数', () => {
  const facets = {
    total: 7,
    results: { success: 3, partial: 1, failed: 2, draft: 1 },
    sources: { manual: 5, mirror: 2, physical: 0, imported: 0, restored: 0 },
  }

  it('结果 chips：各桶计数 +「全部」= 各桶之和', () => {
    expect(facetResultCounts(facets)).toEqual({ all: 7, success: 3, partial: 1, failed: 2, draft: 1 })
  })

  it('来源筛选项：各来源计数 +「全部」= 各来源之和；接口未返回时全 0', () => {
    expect(facetSourceCounts(facets)).toEqual({
      all: 7,
      manual: 5,
      mirror: 2,
      physical: 0,
      imported: 0,
      restored: 0,
    })
    expect(facetSourceCounts(undefined).all).toBe(0)
    expect(facetResultCounts(null).success).toBe(0)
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

  it('prefers backend summary counts over data when present', () => {
    const script = makeScript({
      step_count: 12,
      variable_count: 3,
      sub_script_count: 2,
      // data 故意给出不同数字：有摘要字段时不应再读 data。
      data: { steps: [{ id: 's1', type: 'click' }], variables: { a: '1' } } as never,
    })
    expect(scriptMetaText(script)).toBe('12 步 · 3 变量 · 子脚本 2')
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
  it('用后端运行状态词汇把最近运行归桶；活跃态不进任何桶', () => {
    expect(scriptRunResultBucket(null)).toBe('draft')
    expect(scriptRunResultBucket(undefined)).toBe('draft')
    expect(scriptRunResultBucket({ status: 'succeeded' })).toBe('success')
    expect(scriptRunResultBucket({ status: 'partial' })).toBe('partial')
    expect(scriptRunResultBucket({ status: 'failed' })).toBe('failed')
    expect(scriptRunResultBucket({ status: 'aborted' })).toBe('failed')
    expect(scriptRunResultBucket({ status: 'stopped' })).toBe('failed')
    expect(scriptRunResultBucket({ status: 'interrupted' })).toBe('failed')
    expect(scriptRunResultBucket({ status: 'running' })).toBeNull()
    expect(scriptRunResultBucket({ status: 'queued' })).toBeNull()
    expect(scriptRunResultBucket({ status: 'stopping' })).toBeNull()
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
      { created_at: new Date(2026, 11, 3, 9, 0).toISOString(), status: 'succeeded' },
      { created_at: new Date(2026, 11, 3, 10, 0).toISOString(), status: 'failed' },
      { created_at: new Date(2026, 11, 1, 10, 0).toISOString(), status: 'succeeded' },
      { created_at: new Date(2026, 11, 1, 11, 0).toISOString(), status: 'aborted' },
      { created_at: null, status: 'running' },
    ]
    expect(countRunsToday(runs, now)).toBe(2)
    expect(runPassRate(runs)).toBe(50)
    expect(runPassRate([{ status: 'running' }])).toBeNull()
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

describe('displayScriptId', () => {
  it('新 12 位 id 原样显示，旧 32 位 id 截断', () => {
    expect(displayScriptId('5eed00000001')).toBe('5eed00000001')
    expect(displayScriptId('dace279f4982438c83927b21ddecbd89')).toBe('dace279f4982…')
    expect(displayScriptId('rec_7adedbb74536')).toBe('rec_7adedbb74536')
  })
})
