import { describe, expect, it } from 'vitest'

import type { StepResult } from '@/types/api'

import {
  buildLiveStepRows,
  buildResultStepRows,
  groupLiveStepRows,
  leafProgress,
  subScriptPlansFromEvents,
} from './runSteps'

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

    expect(rows.map((row) => [row.id, row.depth, row.address])).toEqual([
      ['p1', 0, '1'],
      ['p2', 0, '2'],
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

    expect(rows.map((row) => [row.id, row.depth, row.address, row.subScriptName ?? null])).toEqual([
      ['p1', 0, '1', null],
      ['c1', 1, '1-1', '子脚本'],
      ['p2', 0, '2', null],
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

    expect(rows.map((row) => [row.id, row.depth, row.address, row.result !== null])).toEqual([
      ['p1', 0, '1', false],
      ['c1', 1, '1-1', false],
      ['c2', 1, '1-2', false],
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

describe('buildResultStepRows', () => {
  function child(
    id: number,
    stepId: string,
    parent: string,
    name: string,
    scriptName: string,
    options: { type?: string; depth?: number; parentPath?: string[] } = {},
  ) {
    const meta: Record<string, unknown> = {
      parent_step_id: parent,
      depth: options.depth ?? 1,
      script_id: scriptName,
      script_name: scriptName,
    }
    if (options.parentPath) meta.parent_path = options.parentPath
    return result({
      id,
      step_id: stepId,
      step_name: name,
      step_type: options.type ?? 'click',
      output: { sub_script: meta },
    })
  }

  it('历史运行没有 parent_path 时，不同脚本的同名节点不会被拉进别的子树', () => {
    const steps = [
      result({ id: 1, step_id: 's2', step_name: '子脚本1', step_type: 'sub_script' }),
      result({ id: 2, step_id: 's3', step_name: '子脚本2', step_type: 'sub_script' }),
      result({ id: 3, step_id: 's5', step_name: '子脚本4', step_type: 'sub_script' }),
      child(4, 's3', 's2', '清除数据里的s3', '清除数据+放通权限进入', { type: 'app' }),
      child(5, 's5', 's2', '清除数据里的s5', '清除数据+放通权限进入', { type: 'app' }),
      child(6, 'c1', 's3', '子脚本2的节点', 'SDK新账号（海外）', { type: 'wait' }),
      child(7, 'c2', 's5', '子脚本4的节点', '灵妖劫-入服+支付'),
    ]

    const rows = buildResultStepRows(steps)

    expect(rows.map((row) => [row.step_name, row.depth])).toEqual([
      ['子脚本1', 0],
      ['清除数据里的s3', 1],
      ['清除数据里的s5', 1],
      ['子脚本2', 0],
      ['子脚本2的节点', 1],
      ['子脚本4', 0],
      ['子脚本4的节点', 1],
    ])
    expect(rows).toHaveLength(steps.length)
    expect(Math.max(...rows.map((row) => row.depth))).toBe(1)
  })

  it('优先使用后端 node_address，三层嵌套地址为 1-1-1', () => {
    const steps = [
      result({ id: 1, step_id: 's1', step_name: '子脚本1', step_type: 'sub_script' }),
      child(2, 'c1', 's1', '子脚本2', '子脚本2', {
        type: 'sub_script',
        parentPath: ['s1'],
      }),
      child(3, 'g1', 'c1', '孙节点', '孙脚本', {
        depth: 2,
        parentPath: ['s1', 'c1'],
      }),
    ]
    steps[0].output = { node_address: '1' }
    steps[1].output = {
      ...(steps[1].output as Record<string, unknown>),
      node_address: '1-1',
    }
    steps[2].output = {
      ...(steps[2].output as Record<string, unknown>),
      node_address: '1-1-1',
    }

    expect(buildResultStepRows(steps).map((row) => [row.step_id, row.depth, row.address])).toEqual([
      ['s1', 0, '1'],
      ['c1', 1, '1-1'],
      ['g1', 2, '1-1-1'],
    ])
  })

  it('同层兄弟脚本都含同名 sub_script 节点时，按 parent_path 把孙子节点挂回各自的父节点', () => {
    const steps = [
      result({ id: 1, step_id: 's1', step_name: '子脚本1', step_type: 'sub_script' }),
      result({ id: 2, step_id: 's2', step_name: '子脚本2', step_type: 'sub_script' }),
      child(3, 's5', 's1', 'X子脚本', 'X脚本', { type: 'sub_script', parentPath: ['s1'] }),
      child(4, 's5', 's2', 'Y子脚本', 'Y脚本', { type: 'sub_script', parentPath: ['s2'] }),
      child(5, 'z1', 's5', 'z1', 'Z脚本', { depth: 2, parentPath: ['s1', 's5'] }),
      child(6, 'w1', 's5', 'w1', 'W脚本', { depth: 2, parentPath: ['s2', 's5'] }),
    ]

    const rows = buildResultStepRows(steps)

    expect(rows.map((row) => [row.step_name, row.depth])).toEqual([
      ['子脚本1', 0],
      ['X子脚本', 1],
      ['z1', 2],
      ['子脚本2', 0],
      ['Y子脚本', 1],
      ['w1', 2],
    ])
  })

  it('父节点结果缺失时，孤儿行按自身 depth 展示而不是硬编码第 1 层', () => {
    const steps = [
      result({ id: 1, step_id: 'r1', step_name: '主节点' }),
      child(2, 'c1', 'missing', '孤儿节点', '子脚本', { depth: 2 }),
    ]

    const rows = buildResultStepRows(steps)

    expect(rows.map((row) => [row.step_name, row.depth])).toEqual([
      ['主节点', 0],
      ['孤儿节点', 2],
    ])
  })
})

describe('sub_script plan 按 node_path 归属', () => {
  it('同名调用节点的计划不会互相覆盖', () => {
    const plans = subScriptPlansFromEvents([
      {
        type: 'sub_script_started',
        payload: {
          step_id: 's5',
          node_path: ['s1', 's5'],
          script_id: 'A',
          script_name: 'A脚本',
          steps: [{ id: 'a1', name: 'a1', type: 'click' }],
        },
      },
      {
        type: 'sub_script_started',
        payload: {
          step_id: 's5',
          node_path: ['s2', 's5'],
          script_id: 'B',
          script_name: 'B脚本',
          steps: [{ id: 'b1', name: 'b1', type: 'click' }],
        },
      },
    ])

    expect(plans.size).toBe(2)
  })

  it('按调用节点路径展开各自的计划，未执行节点也立即显示', () => {
    const plans = subScriptPlansFromEvents([
      {
        type: 'sub_script_started',
        payload: {
          step_id: 'p1',
          node_path: ['p1'],
          script_id: 'A',
          script_name: 'A脚本',
          steps: [{ id: 'c1', name: 'A子节点', type: 'click' }],
        },
      },
      {
        type: 'sub_script_started',
        payload: {
          step_id: 'p2',
          node_path: ['p2'],
          script_id: 'B',
          script_name: 'B脚本',
          steps: [{ id: 'c1', name: 'B子节点', type: 'click' }],
        },
      },
    ])

    const rows = buildLiveStepRows(
      [
        { id: 'p1', name: '子脚本1', type: 'sub_script' },
        { id: 'p2', name: '子脚本2', type: 'sub_script' },
      ],
      [],
      plans,
    )

    expect(rows.map((row) => [row.name, row.depth, row.subScriptName ?? null])).toEqual([
      ['子脚本1', 0, null],
      ['A子节点', 1, 'A脚本'],
      ['子脚本2', 0, null],
      ['B子节点', 1, 'B脚本'],
    ])
  })
})

describe('groupLiveStepRows', () => {
  it('按 depth 把子脚本节点挂到容器下，后续主节点回到根层', () => {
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
    const rows = buildLiveStepRows(
      [
        { id: 'p1', name: '调用子脚本', type: 'sub_script' },
        { id: 'p2', name: '后续点击', type: 'click' },
      ],
      [],
      plans,
    )

    const groups = groupLiveStepRows(rows)
    expect(groups.map((group) => group.row.id)).toEqual(['p1', 'p2'])
    expect(groups[0]!.children.map((group) => group.row.id)).toEqual(['c1', 'c2'])
    expect(groups[0]!.children[0]!.ancestors).toEqual([groups[0]!.row.key])
    expect(groups[1]!.ancestors).toEqual([])
  })

  it('嵌套子脚本保留祖先链', () => {
    const plans = subScriptPlansFromEvents([
      {
        type: 'sub_script_started',
        payload: {
          step_id: 'p1',
          node_path: ['p1'],
          script_id: 'child',
          script_name: '子脚本',
          steps: [{ id: 'c1', name: '嵌套调用', type: 'sub_script' }],
        },
      },
      {
        type: 'sub_script_started',
        payload: {
          step_id: 'c1',
          node_path: ['p1', 'c1'],
          script_id: 'grand',
          script_name: '孙脚本',
          steps: [{ id: 'g1', name: '孙节点', type: 'click' }],
        },
      },
    ])
    const rows = buildLiveStepRows(
      [{ id: 'p1', name: '调用子脚本', type: 'sub_script' }],
      [],
      plans,
    )
    const groups = groupLiveStepRows(rows)
    const nested = groups[0]!.children[0]!
    const grand = nested.children[0]!
    expect(nested.row.id).toBe('c1')
    expect(grand.row.id).toBe('g1')
    expect(grand.ancestors).toEqual([groups[0]!.row.key, nested.row.key])
  })
})
