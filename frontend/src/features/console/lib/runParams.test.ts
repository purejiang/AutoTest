import { describe, expect, it } from 'vitest'

import type { Script } from '@/types/api'

import {
  draftStillMissing,
  mergeQueueParamDraft,
  mergeScriptVariables,
  missingRequiredVariables,
  queueParamGaps,
  type QueueParamGap,
} from './runParams'

function script(
  id: string,
  variables: Record<string, string> = {},
  required: string[] = [],
  name = id,
): Script {
  return {
    id,
    name,
    data: { variables, required_variables: required, steps: [] },
  } as unknown as Script
}

const item = (uid: string, scriptId: string, variables: Record<string, string> = {}) => ({
  uid,
  scriptId,
  scriptName: scriptId,
  variables,
})

describe('missingRequiredVariables', () => {
  it('必填变量默认值与覆盖都为空 → 缺失', () => {
    const s = script('s1', { account: '' }, ['account'])
    expect(missingRequiredVariables(s, {})).toEqual(['account'])
    expect(missingRequiredVariables(s, { account: '   ' })).toEqual(['account'])
  })

  it('脚本默认值非空即可用，不强制覆盖', () => {
    const s = script('s1', { account: 'default-user' }, ['account'])
    expect(missingRequiredVariables(s, {})).toEqual([])
  })

  it('队列覆盖优先于默认值，覆盖为空仍按默认值判断非空', () => {
    const s = script('s1', { account: 'default-user' }, ['account'])
    expect(missingRequiredVariables(s, { account: 'runtime-user' })).toEqual([])
  })

  it('只拦必填变量，可选变量为空不报缺失', () => {
    const s = script('s1', { optional: '' }, ['account'])
    expect(missingRequiredVariables(s, {})).toEqual(['account'])
  })

  it('根变量引用按原始字符串判为非空（不做本地解析）', () => {
    const s = script('s1', { account: '{{root.account}}' }, ['account'])
    expect(missingRequiredVariables(s, {})).toEqual([])
  })

  it('脚本缺失 / 没有必填声明时返回空数组', () => {
    expect(missingRequiredVariables(null, { a: '' })).toEqual([])
    expect(missingRequiredVariables(script('s1', { a: '' }), {})).toEqual([])
  })
})

describe('queueParamGaps', () => {
  it('只返回缺少必填参数的队列项，保持队列顺序', () => {
    const scripts = new Map<string, Script | null>([
      ['a', script('a', { account: '' }, ['account'], '登录')],
      ['b', script('b', { token: 'fixed' }, ['token'], '下单')],
      ['c', script('c', { env: '' }, [], '巡检')],
    ])
    const gaps = queueParamGaps(
      [item('u1', 'a'), item('u2', 'b'), item('u3', 'c')],
      scripts,
    )
    expect(gaps).toHaveLength(1)
    expect(gaps[0]).toMatchObject({ uid: 'u1', scriptId: 'a', scriptName: 'a' })
    expect(gaps[0].missing).toEqual(['account'])
    expect(gaps[0].required).toEqual(['account'])
  })

  it('找不到脚本详情的队列项跳过（交给后端报错，不误拦）', () => {
    const scripts = new Map<string, Script | null>([['a', null]])
    expect(queueParamGaps([item('u1', 'a'), item('u2', 'unknown')], scripts)).toEqual([])
  })

  it('给出 defaults / required / overrides 供弹窗预填与展示', () => {
    const scripts = new Map<string, Script | null>([
      ['a', script('a', { account: '', password: 'pwd' }, ['account', 'password'])],
    ])
    const gaps = queueParamGaps([item('u1', 'a', { env: 'staging' })], scripts)
    expect(gaps[0].defaults).toEqual({ account: '', password: 'pwd' })
    expect(gaps[0].required).toEqual(['account', 'password'])
    expect(gaps[0].overrides).toEqual({ env: 'staging' })
  })
})

describe('mergeScriptVariables', () => {
  it('覆盖优先，未覆盖的默认值补上', () => {
    expect(mergeScriptVariables({ a: '1', b: '2' }, { a: '9' })).toEqual({ a: '9', b: '2' })
  })

  it('未声明的覆盖键也保留', () => {
    expect(mergeScriptVariables({ a: '1' }, { extra: 'x' })).toEqual({ a: '1', extra: 'x' })
  })
})

describe('mergeQueueParamDraft / draftStillMissing', () => {
  const gap: QueueParamGap = {
    uid: 'u1',
    scriptId: 'a',
    scriptName: '登录',
    required: ['account'],
    missing: ['account'],
    defaults: { account: '' },
    overrides: {},
  }

  it('只写入非空值并保留原有覆盖', () => {
    expect(mergeQueueParamDraft({ env: 'staging' }, { account: '  user  ', password: '  ' })).toEqual({
      env: 'staging',
      account: 'user',
    })
  })

  it('补齐后不再缺失，未补齐仍报缺失', () => {
    expect(draftStillMissing(gap, {})).toEqual(['account'])
    expect(draftStillMissing(gap, { account: 'user' })).toEqual([])
  })

  it('draft 未覆盖时回退到队列覆盖与默认值判断', () => {
    expect(draftStillMissing({ ...gap, overrides: { account: 'from-override' } }, {})).toEqual([])
    expect(draftStillMissing({ ...gap, defaults: { account: 'from-default' } }, {})).toEqual([])
  })
})