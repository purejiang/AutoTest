import { describe, expect, it } from 'vitest'

import type { TimelinePoint } from '../types'
import { buildSummaryCards, type SummarySource } from './summary'

function point(value: number | null): TimelinePoint {
  return { ts: '2026-01-01T00:00:00.000Z', value, dims: {} }
}

function makeData(overrides: Partial<SummarySource> = {}): SummarySource {
  return {
    run: {
      id: 1,
      status: 'succeeded',
      started_at: '2026-01-01T00:00:00.000Z',
      ended_at: '2026-01-01T00:00:10.000Z',
      range: { start: '2026-01-01T00:00:00.000Z', end: '2026-01-01T00:00:10.000Z' },
    },
    steps: [],
    series: {},
    tracks: {
      memory: { unit: 'kb', points: [] },
      battery: { unit: '%', points: [] },
    },
    ...overrides,
  }
}

function card(data: SummarySource | null, key: string, run = null) {
  return buildSummaryCards(data, run).find((item) => item.key === key)!
}

describe('buildSummaryCards', () => {
  it('平均帧率优先用应用帧率，最低帧率与镜像对照写在 hint', () => {
    const data = makeData({
      series: {
        app_fps: {
          metric: 'app_fps',
          unit: 'fps',
          downsampled: false,
          points: [point(60), point(null), point(50)],
          gaps: [],
        },
        mirror_fps: {
          metric: 'mirror_fps',
          unit: 'fps',
          downsampled: false,
          points: [point(40), point(20)],
          gaps: [],
        },
      },
    })
    const fps = card(data, 'fps')
    expect(fps.swatch).toBe('app')
    expect(fps.value).toBe('平均 55.0')
    expect(fps.hint).toBe('最低 50.0 · 镜像 均 30.0 / 最低 20.0')
  })

  it('无应用帧率采样时回退镜像帧率', () => {
    const data = makeData({
      series: {
        app_fps: { metric: 'app_fps', unit: 'fps', downsampled: false, points: [], gaps: [] },
        mirror_fps: {
          metric: 'mirror_fps',
          unit: 'fps',
          downsampled: false,
          points: [point(30), point(22)],
          gaps: [],
        },
      },
    })
    const fps = card(data, 'fps')
    expect(fps.swatch).toBe('mirror')
    expect(fps.value).toBe('平均 26.0')
    expect(fps.hint).toBe('最低 22.0')
  })

  it('两类帧率都无采样时显示占位', () => {
    const fps = card(makeData(), 'fps')
    expect(fps.swatch).toBe('')
    expect(fps.value).toBe('—')
    expect(fps.hint).toBe('本次运行无帧率采样')
  })

  it('运存卡片显示平均占用，hint 给出最大占用与采样点数', () => {
    const data = makeData({
      tracks: {
        memory: {
          unit: 'kb',
          points: [{ pss_kb: 2048 }, { pss_kb: 4096 }, { pss_kb: 3072 }],
        },
        battery: { unit: '%', points: [] },
      },
    })
    const memory = card(data, 'memory')
    expect(memory.label).toBe('运存占用 (PSS)')
    expect(memory.swatch).toBe('track-memory')
    expect(memory.value).toBe('平均 3.00 MB')
    expect(memory.hint).toBe('最大 4.00 MB · 3 个采样点')
  })

  it('无内存采样时显示占位', () => {
    const memory = card(makeData(), 'memory')
    expect(memory.swatch).toBe('')
    expect(memory.value).toBe('—')
    expect(memory.hint).toBe('本次运行无内存采样')
  })

  it('时长、节点结果与电量卡片保持原口径', () => {
    const data = makeData({
      steps: [
        { step_result_id: 1, step_id: 's1', name: 'a', type: 'tap', status: 'passed', node_address: '1', started_at: null, ended_at: null, duration_ms: 1, error: null },
        { step_result_id: 2, step_id: 's2', name: 'b', type: 'tap', status: 'failed', node_address: '2', started_at: null, ended_at: null, duration_ms: 1, error: null },
        { step_result_id: 3, step_id: 's3', name: 'c', type: 'tap', status: 'skipped', node_address: '3', started_at: null, ended_at: null, duration_ms: 0, error: null },
      ],
      tracks: {
        memory: { unit: 'kb', points: [] },
        battery: { unit: '%', points: [{ level: 80 }, { level: 75 }] },
      },
    })
    const cards = buildSummaryCards(data, null)
    expect(cards.map((item) => item.key)).toEqual([
      'duration',
      'steps',
      'fps',
      'memory',
      'battery',
    ])
    expect(cards[0]).toMatchObject({ value: '10.0 s', hint: '共 3 个节点' })
    expect(cards[1]).toMatchObject({ value: '1 通过 / 1 失败', hint: '通过率 33% · 跳过 1' })
    expect(cards[4]).toMatchObject({ value: '80% → 75%', hint: '变化 -5%' })
  })

  it('仅有运行元数据时仍给出时长卡片；都为空返回空数组', () => {
    const cards = buildSummaryCards(null, {
      started_at: '2026-01-01T00:00:00.000Z',
      ended_at: '2026-01-01T00:00:05.000Z',
      total_steps: 2,
    })
    expect(cards[0]).toMatchObject({ value: '5.00 s', hint: '共 2 个节点' })
    expect(buildSummaryCards(null, null)).toEqual([])
  })
})
