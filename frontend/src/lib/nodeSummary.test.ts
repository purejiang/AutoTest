import { describe, expect, it } from 'vitest'

import type { StepNode, StepResult } from '@/types/api'

import { describeNodeParams, describeRunStepOutput } from './nodeSummary'

function step(partial: Partial<StepNode>): StepNode {
  return {
    id: 's1',
    name: '节点',
    type: 'click',
    description: '',
    enabled: true,
    when: null,
    timeout_ms: null,
    delay_before_ms: 0,
    delay_after_ms: 0,
    retry: null,
    on_fail: null,
    screenshot_on_fail: true,
    rerun_safety: 'safe',
    tags: [],
    params: {},
    ...partial,
  } as StepNode
}

describe('describeNodeParams', () => {
  it('describes text/point targets and swipe points', () => {
    expect(
      describeNodeParams(step({ type: 'click', params: { target: { by: 'text', value: '登录' } } })),
    ).toBe('text=登录')
    expect(
      describeNodeParams(step({ type: 'click', params: { target: { by: 'point', x: 10, y: 20 } } })),
    ).toBe('x: 10, y: 20')
    expect(
      describeNodeParams(
        step({
          type: 'swipe',
          params: {
            from: { by: 'point', x: 1, y: 2 },
            to: { by: 'point', x: 3, y: 4 },
            duration_ms: 300,
          },
        }),
      ),
    ).toBe('(1, 2) → (3, 4) · 300 ms')
  })

  it('marks disabled and conditioned nodes', () => {
    expect(
      describeNodeParams(step({ type: 'wait', enabled: false, when: { state: 'visible' } as never })),
    ).toContain('已禁用')
  })
})

describe('describeRunStepOutput', () => {
  it('formats point and gesture outputs', () => {
    const point = { step_id: 's1', output: { x: 10, y: 20 } } as unknown as StepResult
    expect(describeRunStepOutput(point)).toBe('(10, 20)')
    const swipe = {
      step_id: 's1',
      output: { from: { x: 1, y: 2 }, to: { x: 3, y: 4 } },
    } as unknown as StepResult
    expect(describeRunStepOutput(swipe)).toBe('(1, 2) → (3, 4)')
    expect(describeRunStepOutput(null)).toBe('')
    expect(describeRunStepOutput({ step_id: 's1', output: {} } as unknown as StepResult)).toBe('')
  })
})
