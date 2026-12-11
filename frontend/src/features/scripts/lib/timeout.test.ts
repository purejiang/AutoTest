import { describe, expect, it } from 'vitest'

import type { Retry, StepNode } from '@/types/api'

import { createStep } from '../nodeDefaults'
import {
  autoNodeTimeoutMs,
  effectiveNodeTimeoutMs,
  gestureDurationMs,
  STEP_TIMEOUT_MAX_MS,
  resolveStepDelayMs,
  waitDurationMs,
  waitTimeoutCut,
  worstCaseMs,
} from './timeout'

function node(partial: Partial<StepNode>, type: StepNode['type'] = 'click'): StepNode {
  return { ...createStep(type, []), ...partial }
}

const retry = (count: number, interval_ms = 1000): Retry => ({ count, interval_ms })

describe('waitDurationMs / autoNodeTimeoutMs', () => {
  it('sleep 默认 1000ms，until 默认 5000ms', () => {
    expect(waitDurationMs(node({ params: { mode: 'sleep' } }, 'wait'))).toBe(1000)
    expect(waitDurationMs(node({ params: { mode: 'until' } }, 'wait'))).toBe(5000)
  })

  it('非 wait 节点没有等待时长', () => {
    expect(waitDurationMs(node({}, 'click'))).toBeNull()
    expect(autoNodeTimeoutMs(node({}, 'click'))).toBeNull()
  })

  it('继承超时时按等待时长 + 2s 抬升', () => {
    const wait = node({ params: { mode: 'until', timeout_ms: 5000 } }, 'wait')
    expect(autoNodeTimeoutMs(wait)).toBe(7000)
  })
})

describe('waitTimeoutCut', () => {
  it('显式节点超时小于等待 + 2s 时报告截断', () => {
    const wait = node(
      { timeout_ms: 5000, params: { mode: 'until', timeout_ms: 5000 } },
      'wait',
    )
    expect(waitTimeoutCut(wait)).toEqual({ node: 5000, needed: 7000, wait: 5000 })
  })

  it('留空或足够大时不报告', () => {
    const wait = node({ params: { mode: 'until', timeout_ms: 5000 } }, 'wait')
    expect(waitTimeoutCut(wait)).toBeNull()
    expect(waitTimeoutCut({ ...wait, timeout_ms: 7000 })).toBeNull()
  })
})

describe('effectiveNodeTimeoutMs', () => {
  it('继承默认值，wait 抬升', () => {
    const wait = node({ params: { mode: 'until', timeout_ms: 5000 } }, 'wait')
    expect(effectiveNodeTimeoutMs(wait, 8000)).toBe(8000)
    const longWait = node({ params: { mode: 'until', timeout_ms: 9000 } }, 'wait')
    expect(effectiveNodeTimeoutMs(longWait, 8000)).toBe(11000)
  })

  it('手势时长是硬下限（显式值也会被抬到 duration + 2s）', () => {
    const swipe = node({ timeout_ms: 3000, params: { duration_ms: 5000 } }, 'swipe')
    expect(gestureDurationMs(swipe)).toBe(5000)
    expect(effectiveNodeTimeoutMs(swipe, 8000)).toBe(7000)
  })

  it('截图与子脚本未显式设置时按引擎下限抬升', () => {
    expect(effectiveNodeTimeoutMs(node({}, 'screenshot'), 8000)).toBe(60_000)
    expect(effectiveNodeTimeoutMs(node({}, 'sub_script'), 8000)).toBe(STEP_TIMEOUT_MAX_MS)
  })
})

describe('worstCaseMs', () => {
  it('按尝试次数叠加节点超时与重试间隔', () => {
    const click = node({ delay_after_ms: 300 })
    // 0 条件 + 0 停顿前 + 2 × 8000 + 1 × 1000 + 300
    expect(
      worstCaseMs({
        node: click,
        defaultTimeoutMs: 8000,
        defaultRetry: retry(1),
        defaultDelayBeforeMs: 0,
        defaultDelayAfterMs: 0,
      }),
    ).toBe(17_300)
  })

  it('不重试时只算一次动作', () => {
    expect(
      worstCaseMs({
        node: node({}, 'click'),
        defaultTimeoutMs: 8000,
        defaultRetry: null,
        defaultDelayBeforeMs: 0,
        defaultDelayAfterMs: 0,
      }),
    ).toBe(8000)
  })

  it('执行条件与脚本默认停顿计入最坏耗时', () => {
    const wait = node(
      {
        timeout_ms: null,
        delay_before_ms: 0,
        delay_after_ms: 0,
        when: {
          mode: 'require',
          timeout_ms: 3000,
          poll_interval_ms: 350,
          condition: { type: 'target', target: { by: 'text', value: '首页', index: 0 }, state: 'visible' },
        },
        params: { mode: 'until', timeout_ms: 5000 },
      },
      'wait',
    )
    // 条件 3000 + 停顿前 500（脚本默认）+ 8000 + 停顿后 0
    expect(
      worstCaseMs({
        node: wait,
        defaultTimeoutMs: 8000,
        defaultRetry: null,
        defaultDelayBeforeMs: 500,
        defaultDelayAfterMs: 0,
      }),
    ).toBe(11_500)
  })
})

describe('resolveStepDelayMs', () => {
  it('0 = 跟随脚本默认，非 0 覆盖', () => {
    expect(resolveStepDelayMs(0, 500)).toBe(500)
    expect(resolveStepDelayMs(200, 500)).toBe(200)
    expect(resolveStepDelayMs(null, undefined as unknown as number)).toBe(0)
  })
})
