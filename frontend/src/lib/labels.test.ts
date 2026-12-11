import { describe, expect, it } from 'vitest'

import { bilingual } from './labels'

describe('bilingual', () => {
  it('中英文都有时输出「英文（中文）」：全角括号、无空格', () => {
    expect(bilingual('text', '文本')).toBe('text（文本）')
    expect(bilingual('resource_id', '资源 ID')).toBe('resource_id（资源 ID）')
    expect(bilingual('xpath', 'XPath 表达式')).toBe('xpath（XPath 表达式）')
  })

  it('中文为空时只返回英文，不留空括注', () => {
    expect(bilingual('text', '')).toBe('text')
    expect(bilingual('text', '   ')).toBe('text')
  })

  it('英文为空时只返回中文', () => {
    expect(bilingual('', '文本')).toBe('文本')
    expect(bilingual('  ', '文本')).toBe('文本')
  })

  it('两侧都为空时返回空串', () => {
    expect(bilingual('', '')).toBe('')
  })
})
