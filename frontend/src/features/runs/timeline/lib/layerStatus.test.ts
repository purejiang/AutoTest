import { describe, expect, it } from 'vitest'

import type { RunTimeline } from '../types'
import { buildLayerStatusItems } from './layerStatus'

function makeData(layers: RunTimeline['layers']): RunTimeline {
  return {
    run: {
      id: 1,
      status: 'succeeded',
      started_at: '2026-12-24T00:00:00.000Z',
      ended_at: '2026-12-24T00:00:30.000Z',
      range: { start: '2026-12-24T00:00:00.000Z', end: '2026-12-24T00:00:30.000Z' },
    },
    selection: {
      start: '2026-12-24T00:00:00.000Z',
      end: '2026-12-24T00:00:30.000Z',
      kind: 'full',
      clipped: false,
    },
    layers,
    series: {},
    tracks: {},
    steps: [],
    nodes: { failures: [], screenshots: [], network_switches: [], network_density: [] },
    evidence: {
      device_state: { snapshot: null, changes: [] },
      network: { items: [], total: 0, next_cursor: null },
      screenshots: [],
      logcat: { items: [], total: 0, next_cursor: null },
      events: [],
    },
    generated_at: '2026-12-24T00:00:31.000Z',
  }
}

describe('buildLayerStatusItems', () => {
  it('available 不重复显示「已采集」后缀，归入 ok 档位并附覆盖时间', () => {
    const items = buildLayerStatusItems(
      makeData({
        mirror_fps: {
          state: 'available',
          reason: null,
          coverage: [{ start: '2026-12-24T08:00:01.000+08:00', end: '2026-12-24T08:00:28.000+08:00' }],
        },
      }),
    )
    const mirror = items.find((item) => item.key === 'mirror_fps')!
    expect(mirror.tone).toBe('ok')
    expect(mirror.stateText).toBe('')
    expect(mirror.tooltip).toContain('镜像输出帧率：已采集')
    expect(mirror.tooltip).toContain('覆盖：')
  })

  it('未开启/不支持/范围内无记录均用 muted 弱化，仅 failed 用 fail 档位', () => {
    const items = buildLayerStatusItems(
      makeData({
        app_fps: { state: 'unsupported', reason: 'unsupported' },
        network: { state: 'not_enabled', reason: null },
        logcat: { state: 'empty', reason: null },
        screenshots: { state: 'failed', reason: 'sample_failed' },
      }),
    )
    const byKey = Object.fromEntries(items.map((item) => [item.key, item]))
    expect(byKey.app_fps!.tone).toBe('muted')
    expect(byKey.app_fps!.stateText).toBe('不支持')
    expect(byKey.app_fps!.tooltip).toBe('应用帧率：设备/系统不支持')
    expect(byKey.network!.tone).toBe('muted')
    expect(byKey.network!.stateText).toBe('未开启')
    expect(byKey.logcat!.tone).toBe('muted')
    expect(byKey.logcat!.stateText).toBe('范围内无记录')
    expect(byKey.screenshots!.tone).toBe('fail')
    expect(byKey.screenshots!.stateText).toBe('采集失败')
    expect(byKey.screenshots!.tooltip).toContain('采样失败')
  })

  it('缺失的层按未开启处理，英文枚举 reason 翻译为中文，未知错误原文保留', () => {
    const items = buildLayerStatusItems(
      makeData({
        app_fps: { state: 'available', reason: 'fallback_device_state' },
        device_state: { state: 'failed', reason: 'adb disconnected' },
      }),
    )
    const byKey = Object.fromEntries(items.map((item) => [item.key, item]))
    expect(byKey.events!.state).toBe('not_enabled')
    expect(byKey.app_fps!.tooltip).toContain('数据来自设备状态兜底')
    expect(byKey.device_state!.tooltip).toContain('adb disconnected')
  })
})
