import { describe, expect, it } from 'vitest'

import type { StepResult } from '@/types/api'

import { buildLiveStepRows, leafProgress } from './runSteps'

function result(partial: Partial<StepResult> & Pick<StepResult, 'id' | 'step_id'>): StepResult {
  return {
    run_id: 1,
    step_name: partial.step_id,
    step_type: 'click',
    step_index: 0,
    status: 'passed',
    attempts: 1,
    started_at: null,
    ended_at: null,
    duration_ms: 1,
    error: null,
    output: null,
    ...partial,
  }
}

describe('buildLiveStepRows', () => {
  it('父脚本节点不会因为结果兜底而被重复追加到子节点下', () => {
    const steps = [
      { id: 'p1', name: '调用子脚本', type: 'sub_script' },
      { id: 'p2', name: '后续点击', type: 'click' },
    ]
    const results = [
      result({ id: 1, step_id: 'p2', step_name: '后续点击' }),
      result({ id: 2, step_id: 'p1', step_name: '调用子脚本', step_type: 'sub_script' }),
    ]

    const rows = buildLiveStepRows(steps, results)

    expect(rows.map((row) => [row.id, row.depth])).toEqual([
      ['p1', 0],
      ['p2', 0],
    ])
  })

  it('子脚本节点缩进挂在父节点下，后续主节点仍是 depth 0', () => {
    const steps = [
      { id: 'p1', name: '调用子脚本', type: 'sub_script' },
      { id: 'p2', name: '后续点击', type: 'click' },
    ]
    const results = [
      result({ id: 1, step_id: 'p2', step_name: '后续点击' }),
      result({
        id: 2,
        step_id: 'c1',
        step_name: '子点击',
        output: {
          sub_script: {
            parent_step_id: 'p1',
            depth: 1,
            script_id: 'child',
            script_name: '子脚本',
          },
        },
      }),
      result({ id: 3, step_id: 'p1', step_name: '调用子脚本', step_type: 'sub_script' }),
    ]

    const rows = buildLiveStepRows(steps, results)

    expect(rows.map((row) => [row.id, row.depth, row.subScriptName ?? null])).toEqual([
      ['p1', 0, null],
      ['c1', 1, '子脚本'],
      ['p2', 0, null],
    ])
  })
})

describe('sub_script plan expansion', () => {
  it('进入子脚本后，计划里未执行的节点也立即展开', () => {
    const steps = [{ id: 'p1', name: '调用子脚本', type: 'sub_script' }]
    const plans = new Map([
      [
        'p1',
        {
          stepId: 'p1',
          scriptId: 'child',
          scriptName: '子脚本',
          steps: [
            { id: 'c1', name: '子点击1', type: 'click' },
            { id: 'c2', name: '子点击2', type: 'click' },
          ],
        },
      ],
    ])

    const rows = buildLiveStepRows(steps, [], plans)

    expect(rows.map((row) => [row.id, row.depth, row.result !== null])).toEqual([
      ['p1', 0, false],
      ['c1', 1, false],
      ['c2', 1, false],
    ])
  })

  it('进度只数叶子节点：容器 sub_script 不计，子节点逐个完成', () => {
    const steps = [
      { id: 'p1', name: '子脚本1', type: 'sub_script' },
      { id: 'p2', name: '子脚本2', type: 'sub_script' },
    ]
    const plan = (stepId: string, scriptName: string) => ({
      stepId,
      scriptId: stepId,
      scriptName,
      steps: Array.from({ length: 5 }, (_, index) => ({
        id: `${stepId}-c${index}`,
        name: `节点${index}`,
        type: 'click',
      })),
    })
    const plans = new Map([
      ['p1', plan('p1', '子脚本1')],
      ['p2', plan('p2', '子脚本2')],
    ])
    const results = Array.from({ length: 5 }, (_, index) =>
      result({
        id: index + 1,
        step_id: `p1-c${index}`,
        output: {
          sub_script: {
            parent_step_id: 'p1',
            depth: 1,
            script_id: 'p1',
            script_name: '子脚本1',
          },
        },
      }),
    )

    const rows = buildLiveStepRows(steps, results, plans)
    expect(leafProgress(rows, 'running')).toEqual({ current: 5, total: 10, percent: 50 })

    const sixth = result({
      id: 6,
      step_id: 'p2-c0',
      output: {
        sub_script: {
          parent_step_id: 'p2',
          depth: 1,
          script_id: 'p2',
          script_name: '子脚本2',
        },
      },
    })
    expect(leafProgress(buildLiveStepRows(steps, [...results, sixth], plans), 'running')).toEqual({
      current: 6,
      total: 10,
      percent: 60,
    })
  })
})

describe('sub_script plan id collision', () => {
  it('子节点 id 与父 sub_script 节点 id 重名时不会把子节点展开成嵌套子脚本', () => {
    const steps = [{ id: 's2', name: '子脚本1', type: 'sub_script' }]
    const plans = new Map([
      [
        's2',
        {
          stepId: 's2',
          scriptId: 'child',
          scriptName: '子脚本',
          steps: [
            { id: 's2', name: '清除数据1', type: 'app' },
            { id: 's12', name: '等待3', type: 'wait' },
          ],
        },
      ],
    ])

    const rows = buildLiveStepRows(steps, [], plans)

    expect(rows.map((row) => [row.id, row.depth, row.type])).toEqual([
      ['s2', 0, 'sub_script'],
      ['s2', 1, 'app'],
      ['s12', 1, 'wait'],
    ])
  })
})
