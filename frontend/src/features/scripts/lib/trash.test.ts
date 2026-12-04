import { describe, expect, it } from 'vitest'

import {
  trashEmptyFeedback,
  trashRemainingDays,
  trashRemainingLabel,
  trashRemainingMs,
} from './trash'

const NOW = new Date('2026-12-04T10:00:00+08:00')
const DAY = 24 * 60 * 60 * 1000

function isoAfter(ms: number): string {
  return new Date(NOW.getTime() + ms).toISOString()
}

describe('回收站剩余天数', () => {
  it('按 purge_at 向上取整计算剩余天数', () => {
    expect(trashRemainingDays(isoAfter(30 * DAY), NOW)).toBe(30)
    // 29 天 1 分钟 → 30 天（不足一天按一天算）
    expect(trashRemainingDays(isoAfter(29 * DAY + 60_000), NOW)).toBe(30)
    expect(trashRemainingDays(isoAfter(DAY), NOW)).toBe(1)
  })

  it('已过期 / 无法解析 / 缺失分别返回 0 或 null', () => {
    expect(trashRemainingMs(isoAfter(-1000), NOW)).toBe(0)
    expect(trashRemainingDays(isoAfter(-1000), NOW)).toBe(0)
    expect(trashRemainingDays(null, NOW)).toBeNull()
    expect(trashRemainingDays('not-a-date', NOW)).toBeNull()
  })

  it('渲染「N 天后永久删除」，过期显示今天', () => {
    expect(trashRemainingLabel(isoAfter(3 * DAY), NOW)).toBe('3 天后永久删除')
    expect(trashRemainingLabel(isoAfter(-DAY), NOW)).toBe('今天永久删除')
    expect(trashRemainingLabel(null, NOW)).toBeNull()
  })
})

describe('清空回收站结果汇总', () => {
  it('全部成功 / 部分失败 / 全部失败', () => {
    expect(trashEmptyFeedback(3, 0)).toEqual({
      tone: 'success',
      message: '已永久删除 3 个脚本',
    })
    expect(trashEmptyFeedback(2, 1)).toEqual({
      tone: 'warning',
      message: '已永久删除 2 个；1 个仍被引用，未删除',
    })
    expect(trashEmptyFeedback(0, 2)).toEqual({
      tone: 'error',
      message: '2 个脚本仍被其他脚本引用，未能永久删除',
    })
  })
})
