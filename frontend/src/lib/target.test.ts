import { describe, expect, it } from 'vitest'

import type { Target } from '@/types/api'

import {
  PICK_ATTR_OPTIONS,
  TARGET_BY_OPTIONS,
  isPointTarget,
  locatorModeOf,
  targetByLabel,
  withLocatorMode,
} from './target'

describe('TARGET_BY_OPTIONS', () => {
  it('只剩 6 个元素属性，标签统一「英文（中文）」', () => {
    expect(TARGET_BY_OPTIONS.map((option) => option.value)).toEqual([
      'text',
      'text_contains',
      'resource_id',
      'content_desc',
      'class_name',
      'xpath',
    ])
    expect(TARGET_BY_OPTIONS.map((option) => option.label)).toEqual([
      'text（文本）',
      'text_contains（文本包含）',
      'resource_id（资源 ID）',
      'content_desc（内容描述）',
      'class_name（类名）',
      'xpath（XPath 表达式）',
    ])
    expect(TARGET_BY_OPTIONS.some((option) => option.value === 'point')).toBe(false)
  })
})

describe('targetByLabel', () => {
  it('元素属性与 TARGET_BY_OPTIONS 的 label 一致', () => {
    for (const option of TARGET_BY_OPTIONS) {
      expect(targetByLabel(option.value)).toBe(option.label)
    }
  })

  it('坐标点与历史脏值也有可读文案', () => {
    expect(targetByLabel('point')).toBe('point（坐标点）')
    expect(targetByLabel('legacy_by')).toBe('legacy_by')
  })
})

describe('PICK_ATTR_OPTIONS', () => {
  it('拾取可回填三个属性，标签统一「英文（中文）」', () => {
    expect(PICK_ATTR_OPTIONS.map((option) => option.value)).toEqual(['text', 'content_desc', 'resource_id'])
    expect(PICK_ATTR_OPTIONS.map((option) => option.label)).toEqual([
      'text（文本）',
      'content_desc（内容描述）',
      'resource_id（资源 ID）',
    ])
  })
})

describe('locatorModeOf / isPointTarget', () => {
  it('空目标按元素定位，point 目标才是坐标定位', () => {
    expect(locatorModeOf(null)).toBe('element')
    expect(locatorModeOf(undefined)).toBe('element')
    expect(locatorModeOf({ by: 'text', value: '登录', index: 0 })).toBe('element')
    expect(locatorModeOf({ by: 'point', x: 1, y: 2 })).toBe('point')
    expect(isPointTarget({ by: 'point', x: 1, y: 2 })).toBe(true)
    expect(isPointTarget({ by: 'xpath', value: '//node' })).toBe(false)
    expect(isPointTarget(null)).toBe(false)
  })
})

describe('withLocatorMode', () => {
  it('元素 → 坐标：保留 value/index/source_screen，缺省 x/y 补 0', () => {
    const element: Target = { by: 'text', value: '登录', index: 2, source_screen: [1080, 2400] }
    expect(withLocatorMode(element, 'point')).toEqual({
      by: 'point',
      value: '登录',
      index: 2,
      source_screen: [1080, 2400],
      x: 0,
      y: 0,
    })
    // 纯函数：不改入参
    expect(element).toEqual({ by: 'text', value: '登录', index: 2, source_screen: [1080, 2400] })
  })

  it('元素 → 坐标：已有坐标不覆盖', () => {
    const element: Target = { by: 'resource_id', value: 'login', index: 1, x: 12, y: 34 }
    expect(withLocatorMode(element, 'point')).toMatchObject({ by: 'point', x: 12, y: 34 })
  })

  it('坐标 → 元素：删除 source_screen，保留 x/y，value 置空、index 保留、by 回 text', () => {
    const point: Target = { by: 'point', x: 10, y: 20, index: 3, source_screen: [540, 1200] }
    const result = withLocatorMode(point, 'element')
    expect(result).toEqual({ by: 'text', value: '', index: 3, x: 10, y: 20 })
    expect(result).not.toHaveProperty('source_screen')
  })

  it('来回切换不丢 index 与坐标', () => {
    const point: Target = { by: 'point', x: 10, y: 20, index: 3, source_screen: [540, 1200] }
    const toElement = withLocatorMode(point, 'element')
    const backToPoint = withLocatorMode(toElement, 'point')
    expect(backToPoint).toMatchObject({ by: 'point', index: 3, x: 10, y: 20 })
    // source_screen 在坐标 → 元素时按约定丢弃
    expect(backToPoint).not.toHaveProperty('source_screen')
  })

  it('元素 → 坐标 → 元素：index 保留，value 按坐标语义清空，坐标保留', () => {
    const element: Target = { by: 'text', value: '登录', index: 4 }
    const backToElement = withLocatorMode(withLocatorMode(element, 'point'), 'element')
    expect(backToElement).toEqual({ by: 'text', value: '', index: 4, x: 0, y: 0 })
  })

  it('同档切换只做浅拷贝，不丢 by/value/index/坐标', () => {
    const element: Target = { by: 'xpath', value: '//node', index: 5 }
    expect(withLocatorMode(element, 'element')).toEqual(element)
    const point: Target = { by: 'point', x: 7, y: 8, index: 2, source_screen: [720, 1280] }
    expect(withLocatorMode(point, 'point')).toEqual(point)
  })

  it('null / undefined 按空元素目标处理', () => {
    expect(withLocatorMode(null, 'element')).toEqual({ by: 'text', value: '', index: 0 })
    expect(withLocatorMode(undefined, 'element')).toEqual({ by: 'text', value: '', index: 0 })
    expect(withLocatorMode(null, 'point')).toEqual({ by: 'point', value: '', index: 0, x: 0, y: 0 })
  })
})
