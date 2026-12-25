import { describe, expect, it } from 'vitest'

import type { ScriptSettings } from '@/types/api'

import { createDefaultWhen } from './lib/condition'
import {
  DEFAULT_SCRIPT_SETTINGS,
  applyNewNodeDefaults,
  createStep,
  duplicateStep,
  normalizeDraft,
  resolveTriState,
} from './nodeDefaults'

describe('脚本采集与截图三态设置', () => {
  it('五项默认均为 follow，null 归一为 follow', () => {
    for (const key of ['logcat', 'network_capture', 'device_state', 'screenshot_on_fail', 'screenshot_each_step'] as const) {
      expect(DEFAULT_SCRIPT_SETTINGS[key]).toBe('follow')
      expect(normalizeDraft({ steps: [] }).settings[key]).toBe('follow')
      expect(
        normalizeDraft({ settings: { [key]: null } as unknown as ScriptSettings }).settings[key],
      ).toBe('follow')
    }
  })

  it('旧布尔归一为 on/off，显式三态保留', () => {
    const data = normalizeDraft({
      settings: {
        logcat: true,
        network_capture: false,
        device_state: 'off',
        screenshot_on_fail: 'on',
        screenshot_each_step: false,
      } as unknown as ScriptSettings,
    })
    expect(data.settings).toMatchObject({
      logcat: 'on',
      network_capture: 'off',
      device_state: 'off',
      screenshot_on_fail: 'on',
      screenshot_each_step: 'off',
    })
  })

  it('resolveTriState 按 follow 用全局默认、on/off 覆盖', () => {
    expect(resolveTriState('follow', true)).toBe(true)
    expect(resolveTriState('follow', false)).toBe(false)
    expect(resolveTriState('on', false)).toBe(true)
    expect(resolveTriState('off', true)).toBe(false)
  })
})

describe('脚本默认重试来源折叠', () => {
  it('旧 defaults.retry 在 settings.retry 为空时折叠进来，并清空 defaults', () => {
    const data = normalizeDraft({
      settings: { retry: null } as ScriptSettings,
      defaults: { retry: { count: 2, interval_ms: 500 } },
      steps: [],
    })
    expect(data.settings.retry).toEqual({ count: 2, interval_ms: 500 })
    expect(data.defaults.retry).toBeNull()
  })

  it('settings.retry 已有值时优先保留，defaults.retry 仍被清空', () => {
    const data = normalizeDraft({
      settings: { retry: { count: 1, interval_ms: 1000 } } as ScriptSettings,
      defaults: { retry: { count: 9, interval_ms: 9000 } },
      steps: [],
    })
    expect(data.settings.retry).toEqual({ count: 1, interval_ms: 1000 })
    expect(data.defaults.retry).toBeNull()
  })
})

describe('必填参数归一', () => {
  it('只保留仍存在的变量名，旧数据/删除变量后的陈旧名字丢弃', () => {
    const data = normalizeDraft({
      steps: [],
      variables: { account: '', password: 'x' },
      required_variables: ['account', 'removed'],
    })
    expect(data.required_variables).toEqual(['account'])
    expect(normalizeDraft({ steps: [] }).required_variables).toEqual([])
  })
})

describe('新建节点默认重跑安全性', () => {
  it('缺省为 safe，非法值回退 safe', () => {
    expect(DEFAULT_SCRIPT_SETTINGS.default_rerun_safety).toBe('safe')
    expect(normalizeDraft({ steps: [] }).settings.default_rerun_safety).toBe('safe')
    expect(
      normalizeDraft({ settings: { default_rerun_safety: 'unsafe' } as unknown as ScriptSettings })
        .settings.default_rerun_safety,
    ).toBe('safe')
  })

  it('applyNewNodeDefaults 把脚本默认写进新节点', () => {
    const step = createStep('click', [])
    const next = applyNewNodeDefaults(step, {
      ...DEFAULT_SCRIPT_SETTINGS,
      default_rerun_safety: 'destructive',
    })
    expect(next.rerun_safety).toBe('destructive')
    expect(step.rerun_safety).toBe('safe') // 不修改原对象
  })
})


describe('duplicateStep', () => {
  it('分配新 id、名称加副本，并深拷贝条件/参数', () => {
    const step = createStep('click', [])
    step.when = createDefaultWhen()
    const copy = duplicateStep(step, ['s1'])
    expect(copy.id).toBe('s2')
    expect(copy.name).toContain('副本')
    expect(copy.when).not.toBe(step.when)
    expect(copy.when).toEqual(step.when)
    expect(step.id).toBe('s1')
  })
})

describe('运行边界默认兼容', () => {
  it('旧脚本缺 boundary 保持缺失（不强迫回写 off），显式配置保留', () => {
    const oldData = normalizeDraft({ steps: [] })
    expect('boundary' in oldData.settings).toBe(false)
    expect(
      'boundary' in normalizeDraft({ settings: { boundary: null } as unknown as ScriptSettings, steps: [] }).settings,
    ).toBe(false)

    const boundary = {
      mode: 'auto' as const,
      allowed_packages: ['com.example.game'],
      max_handled_per_run: 10,
      rules: [],
    }
    const kept = normalizeDraft({ settings: { boundary } as unknown as ScriptSettings, steps: [] })
    expect(kept.settings.boundary).toEqual(boundary)
  })
})
