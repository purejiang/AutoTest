import { describe, expect, it } from 'vitest'

import type { BoundaryRule, BoundarySettings } from '@/types/api'

import {
  DEFAULT_BOUNDARY_SETTINGS,
  boundaryRuleMissingFields,
  boundaryRuleNeedsText,
  createBoundaryRule,
  isInAppRule,
  normalizeBoundary,
  normalizeBoundaryRule,
  withDismissType,
} from './boundary'

function rule(overrides: Partial<BoundaryRule> = {}): BoundaryRule {
  return {
    id: 'r1',
    when_package: ['com.android.permissioncontroller'],
    when_text_any: ['发送通知'],
    dismiss: { type: 'click', target: { by: 'text', value: '允许' } },
    max_per_run: 1,
    ...overrides,
  }
}

describe('normalizeBoundary', () => {
  it('缺省/空值按 off 处理，并补齐默认字段', () => {
    expect(normalizeBoundary(undefined)).toEqual(DEFAULT_BOUNDARY_SETTINGS)
    expect(normalizeBoundary({ mode: 'off' })).toEqual(DEFAULT_BOUNDARY_SETTINGS)
    expect(normalizeBoundary({ mode: 'bad' as BoundarySettings['mode'] }).mode).toBe('off')
    const normalized = normalizeBoundary({ mode: 'auto', max_handled_per_run: 500 })
    expect(normalized.mode).toBe('auto')
    expect(normalized.max_handled_per_run).toBe(100)
  })

  it('保留显式配置并归一化规则结构', () => {
    const normalized = normalizeBoundary({
      mode: 'auto',
      allowed_packages: ['com.example.game'],
      max_handled_per_run: 5,
      rules: [
        {
          id: 'notice',
          when_package: ['com.example.game'],
          when_text_any: ['公告'],
          dismiss: { type: 'key', key: 'back' },
          max_per_run: 2,
        },
        {
          id: 'click',
          when_package: ['com.android.permissioncontroller'],
          when_text_any: [],
          dismiss: { type: 'click', target: { by: 'resource_id', value: 'allow' } },
          max_per_run: 1,
        },
      ],
    })
    expect(normalized.allowed_packages).toEqual(['com.example.game'])
    expect(normalized.rules[0]?.dismiss).toEqual({ type: 'key', key: 'back' })
    expect(normalized.rules[1]?.dismiss).toEqual({
      type: 'click',
      target: { by: 'resource_id', value: 'allow' },
    })
  })

  it('非法 dismiss 回退为 text 点击目标', () => {
    const normalized = normalizeBoundaryRule({
      id: 'r',
      when_package: ['a'],
      dismiss: { type: 'click', target: { by: 'xpath', value: '//x' } } as never,
    })
    expect(normalized.dismiss).toEqual({ type: 'click', target: { by: 'text', value: '//x' } })
  })
})

describe('规则构造与基本必填判断', () => {
  it('createBoundaryRule 生成唯一 id 与可编辑默认结构', () => {
    const first = createBoundaryRule([])
    expect(first.id).toBe('rule-1')
    expect(first.dismiss).toEqual({ type: 'click', target: { by: 'text', value: '' } })
    const second = createBoundaryRule([rule({ id: 'rule-1' }), rule({ id: 'rule-2' })])
    expect(second.id).toBe('rule-3')
  })

  it('应用内规则必须填写命中文本', () => {
    const inApp = rule({ when_package: ['com.example.game'], when_text_any: [] })
    expect(isInAppRule(inApp, ['com.example.game'])).toBe(true)
    expect(boundaryRuleNeedsText(inApp, ['com.example.game'])).toBe(true)
    expect(boundaryRuleNeedsText(rule({ when_text_any: ['公告'] }), ['com.example.game'])).toBe(false)
    expect(boundaryRuleNeedsText(rule(), ['com.example.game'])).toBe(false)
  })

  it('缺少 id 或命中包名时给基本提示', () => {
    expect(boundaryRuleMissingFields(rule({ id: '' }))).toBe(true)
    expect(boundaryRuleMissingFields(rule({ when_package: [] }))).toBe(true)
    expect(boundaryRuleMissingFields(rule())).toBe(false)
  })

  it('withDismissType 切换时保留已有点击目标', () => {
    const clickRule = rule({ dismiss: { type: 'click', target: { by: 'resource_id', value: 'allow' } } })
    expect(withDismissType(clickRule, 'key')).toEqual({ type: 'key', key: 'back' })
    expect(withDismissType(rule({ dismiss: { type: 'key', key: 'back' } }), 'click')).toEqual({
      type: 'click',
      target: { by: 'text', value: '' },
    })
  })
})
