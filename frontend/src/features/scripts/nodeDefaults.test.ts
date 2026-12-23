import { describe, expect, it } from 'vitest'

import type { ScriptSettings } from '@/types/api'

import { createDefaultWhen } from './lib/condition'
import {
  DEFAULT_SCRIPT_SETTINGS,
  applyNewNodeDefaults,
  createStep,
  duplicateStep,
  normalizeDraft,
} from './nodeDefaults'

describe('脚本采集设置', () => {
  it('network_capture 默认关闭，旧 null 也归一到 false', () => {
    expect(DEFAULT_SCRIPT_SETTINGS.network_capture).toBe(false)
    expect(normalizeDraft({ steps: [] }).settings.network_capture).toBe(false)
    expect(
      normalizeDraft({ settings: { network_capture: null } as unknown as ScriptSettings })
        .settings.network_capture,
    ).toBe(false)
  })

  it('保留脚本里的显式开关', () => {
    const on = normalizeDraft({ settings: { network_capture: true } as ScriptSettings })
    const off = normalizeDraft({ settings: { network_capture: false } as ScriptSettings })
    expect(on.settings.network_capture).toBe(true)
    expect(off.settings.network_capture).toBe(false)
  })

  it('device_state 默认开启：缺省 / null 归一为 true', () => {
    expect(DEFAULT_SCRIPT_SETTINGS.device_state).toBe(true)
    expect(normalizeDraft({ steps: [] }).settings.device_state).toBe(true)
    expect(
      normalizeDraft({ settings: { device_state: null } as unknown as ScriptSettings }).settings
        .device_state,
    ).toBe(true)
  })

  it('device_state 只有显式 false 才关闭，显式 true 保持 true', () => {
    expect(normalizeDraft({ settings: { device_state: false } as ScriptSettings }).settings.device_state).toBe(
      false,
    )
    expect(normalizeDraft({ settings: { device_state: true } as ScriptSettings }).settings.device_state).toBe(
      true,
    )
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
