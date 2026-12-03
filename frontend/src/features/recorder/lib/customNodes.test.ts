import { describe, expect, it } from 'vitest'

import type { RecordingEvent, ScriptData } from '@/types/api'

import {
  buildCustomStep,
  createCustomNodeDraft,
  mergeCustomSteps,
  mergeSessionTimeline,
  nextCustomNodeId,
  validateCustomNode,
  validateCustomNodes,
  type CustomNodeDraft,
} from './customNodes'

function draft(overrides: Partial<CustomNodeDraft> = {}): CustomNodeDraft {
  return { id: 'c1', type: 'assert', name: '检查会员标识', target: '会员', anchorSeq: null, ...overrides }
}

function event(seq: number): RecordingEvent {
  return {
    seq,
    kind: 'tap',
    payload: { x: seq, y: seq },
    confidence: 'high',
    created_at: '2026-12-02T10:00:01Z',
  }
}

function scriptData(steps: ScriptData['steps']): ScriptData {
  return {
    schema_version: 1,
    name: '录制脚本',
    notes: '',
    variables: {},
    settings: {} as ScriptData['settings'],
    defaults: { retry: null },
    steps,
  }
}

describe('customNodes', () => {
  it('validates name / target and generates incremental ids', () => {
    expect(validateCustomNode(draft())).toBeNull()
    expect(validateCustomNode(draft({ name: '' }))).toContain('节点名称')
    expect(validateCustomNode(draft({ target: '' }))).toContain('断言目标')
    expect(validateCustomNode(draft({ type: 'wait', target: 'abc' }))).toContain('毫秒数')
    expect(validateCustomNode(draft({ type: 'wait', target: '' }))).toBeNull()
    expect(validateCustomNode(draft({ type: 'screenshot', target: '' }))).toBeNull()

    expect(nextCustomNodeId([])).toBe('c1')
    expect(nextCustomNodeId([draft(), draft({ id: 'c4' })])).toBe('c5')
    expect(createCustomNodeDraft('click', [draft()], 3)).toMatchObject({ id: 'c2', type: 'click', anchorSeq: 3 })

    expect(validateCustomNodes([draft(), draft({ id: 'c2' })])).toEqual([
      { id: 'c2', message: '节点名称「检查会员标识」重复' },
    ])
  })

  it('builds contract-shaped steps for assert / wait / input', () => {
    const assertStep = buildCustomStep(draft(), 5)
    expect(assertStep).toMatchObject({
      id: 's5',
      type: 'assert',
      name: '检查会员标识',
      rerun_safety: 'stateful',
      tags: ['custom'],
      params: { kind: 'exists', target: { by: 'text', value: '会员' } },
    })

    const waitStep = buildCustomStep(draft({ id: 'c2', type: 'wait', name: '等 1.5s', target: '1500' }), 6)
    expect(waitStep).toMatchObject({ id: 's6', type: 'wait', params: { mode: 'sleep', ms: 1500 }, rerun_safety: 'safe' })

    const inputStep = buildCustomStep(draft({ id: 'c3', type: 'input', name: '输入账号', target: '138' }), 7)
    expect(inputStep.params).toEqual({ text: '138' })
  })

  it('appends custom steps after generated steps with unique ids', () => {
    const base = scriptData([
      { id: 's1', name: '点击', type: 'click', params: {} } as ScriptData['steps'][number],
      { id: 's8', name: '输入', type: 'input', params: {} } as ScriptData['steps'][number],
    ])
    const result = mergeCustomSteps(base, [draft(), draft({ id: 'c2', type: 'wait', name: '等', target: '800' })])
    expect(result.errors).toEqual([])
    expect(result.added).toBe(2)
    expect(result.data.steps.map((step) => step.id)).toEqual(['s1', 's8', 's9', 's10'])
    expect(result.data.steps[2]!.type).toBe('assert')
    expect(result.data.steps[3]!.type).toBe('wait')
    // 原数据不被修改（PUT 前保留 to_script 返回体）。
    expect(base.steps).toHaveLength(2)
  })

  it('refuses to merge invalid drafts and keeps the original data', () => {
    const base = scriptData([])
    const result = mergeCustomSteps(base, [draft({ target: '' })])
    expect(result.added).toBe(0)
    expect(result.errors).toHaveLength(1)
    expect(result.data).toBe(base)
  })

  it('interleaves custom nodes after their anchor event in the session timeline', () => {
    const items = mergeSessionTimeline(
      [event(1), event(2), event(3)],
      [draft({ id: 'c1', anchorSeq: 2 }), draft({ id: 'c2', type: 'wait', name: '等', target: '500', anchorSeq: 2 })],
    )
    expect(items.map((item) => (item.kind === 'event' ? `e${item.event.seq}` : item.draft.id))).toEqual([
      'e1',
      'e2',
      'c1',
      'c2',
      'e3',
    ])
  })
})