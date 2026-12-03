import { describe, expect, it } from 'vitest'

import type { Recording } from '@/types/api'

import {
  recordingDurationText,
  recordingKindCounts,
  recordingRowState,
  videoFallbackNotice,
} from './recordingState'

function recording(overrides: Partial<Recording> = {}): Recording {
  return {
    id: 'rec_1',
    name: '登录',
    mode: 'web',
    serial: 'adb-1',
    status: 'stopped',
    started_at: '2026-12-02T10:00:00Z',
    ended_at: '2026-12-02T10:01:04Z',
    event_count: 0,
    script_id: null,
    script_name: null,
    meta: null,
    created_at: '2026-12-02T10:00:00Z',
    ...overrides,
  }
}

describe('recordingState', () => {
  it('derives row state from status and generated script', () => {
    expect(recordingRowState(recording({ status: 'recording' }))).toMatchObject({ key: 'recording', tone: 'red' })
    expect(recordingRowState(recording({ status: 'paused' }))).toMatchObject({ key: 'paused', tone: 'amber' })
    expect(recordingRowState(recording())).toMatchObject({ key: 'draft', label: '草稿' })
    expect(recordingRowState(recording({ script_id: 'script-1' }))).toMatchObject({
      key: 'converted',
      label: '已生成脚本',
      tone: 'green',
    })
  })

  it('formats duration only for finished recordings', () => {
    expect(recordingDurationText(recording())).toBe('01:04')
    expect(recordingDurationText(recording({ status: 'recording', ended_at: null }))).toBe('进行中')
    expect(recordingDurationText(recording({ status: 'paused', ended_at: null }))).toBe('已暂停')
    expect(recordingDurationText(recording({ started_at: null }))).toBe('—')
  })

  it('counts event kinds in a stable order and folds unknown kinds', () => {
    const counts = recordingKindCounts([
      { kind: 'swipe' },
      { kind: 'tap' },
      { kind: 'input' },
      { kind: 'tap' },
      { kind: 'key' },
      { kind: 'weird' },
    ])
    expect(counts).toEqual([
      { key: 'tap', label: '点击', count: 2 },
      { key: 'swipe', label: '滑动', count: 1 },
      { key: 'input', label: '输入', count: 1 },
      { key: 'key', label: '按键', count: 1 },
      { key: 'other', label: '其他', count: 1 },
    ])
    expect(recordingKindCounts([])).toEqual([])
  })

  it('explains no-screenrecord / failed video without blocking recording', () => {
    const skipped = videoFallbackNotice(
      recording({
        status: 'recording',
        meta: { video: { enabled: true, status: 'skipped', error: 'no screenrecord', segments: [] } },
      }),
    )
    expect(skipped).toMatchObject({ severity: 'warning', title: '设备不支持录屏（无 screenrecord）' })
    expect(skipped?.description).toContain('事件录制与转脚本不受影响')

    const failed = videoFallbackNotice(
      recording({ meta: { video: { enabled: true, status: 'failed', error: '编码器挂了', segments: [] } } }),
    )
    expect(failed?.title).toBe('录屏失败，事件录制继续')
    expect(failed?.description).toBe('编码器挂了')

    expect(
      videoFallbackNotice(recording({ meta: { video: { enabled: true, status: 'completed', segments: [] } } })),
    ).toBeNull()
    expect(videoFallbackNotice(recording())).toBeNull()
  })
})