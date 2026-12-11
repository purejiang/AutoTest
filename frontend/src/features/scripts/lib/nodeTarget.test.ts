import { describe, expect, it } from 'vitest'

import { createStep } from '../nodeDefaults'
import { hasPrimaryTarget, primaryTargetOf } from './nodeTarget'

describe('hasPrimaryTarget', () => {
  it('click / long_click 始终有主目标', () => {
    expect(hasPrimaryTarget(createStep('click', []))).toBe(true)
    expect(hasPrimaryTarget(createStep('long_click', []))).toBe(true)
  })

  it('wait 只有等待元素模式有主目标', () => {
    expect(hasPrimaryTarget(createStep('wait', []))).toBe(false)
    expect(
      hasPrimaryTarget({ ...createStep('wait', []), params: { mode: 'until', target: { by: 'text', value: '首页' } } }),
    ).toBe(true)
  })

  it('assert 只有目标类断言有主目标', () => {
    expect(hasPrimaryTarget(createStep('assert', []))).toBe(true)
    expect(
      hasPrimaryTarget({ ...createStep('assert', []), params: { kind: 'foreground', value: 'com.demo' } }),
    ).toBe(false)
    expect(
      hasPrimaryTarget({ ...createStep('assert', []), params: { kind: 'text_contains', target: { by: 'text', value: 'x' } } }),
    ).toBe(true)
  })

  it('手势与输入在字段行内切换，不算主目标', () => {
    expect(hasPrimaryTarget(createStep('swipe', []))).toBe(false)
    expect(hasPrimaryTarget(createStep('drag', []))).toBe(false)
    expect(hasPrimaryTarget(createStep('input', []))).toBe(false)
  })
})

describe('primaryTargetOf', () => {
  it('返回主目标对象；没有时为 null', () => {
    expect(primaryTargetOf(createStep('wait', []))).toBeNull()
    const target = { by: 'text' as const, value: '登录', index: 0 }
    const click = { ...createStep('click', []), params: { target } }
    expect(primaryTargetOf(click)).toEqual(target)
  })
})
