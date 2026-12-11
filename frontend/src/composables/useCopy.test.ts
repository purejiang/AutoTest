import { ElMessage } from 'element-plus'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useCopy } from './useCopy'

const { copyText } = vi.hoisted(() => ({ copyText: vi.fn() }))

vi.mock('@/lib/clipboard', () => ({ copyText }))

const DEFAULT_FAIL = '复制失败，请检查浏览器剪贴板权限'

// restoreMocks 会在每个用例前还原间谍，所以在用例内重新挂；返回空 handler 避免真的弹提示。
function spyMessages() {
  const success = vi.spyOn(ElMessage, 'success').mockReturnValue({ close: () => {} })
  const error = vi.spyOn(ElMessage, 'error').mockReturnValue({ close: () => {} })
  return { success, error }
}

describe('useCopy', () => {
  beforeEach(() => {
    copyText.mockReset()
  })

  it('复制成功：返回 true 并提示「已复制」', async () => {
    const { success, error } = spyMessages()
    copyText.mockResolvedValue(true)
    const { copy } = useCopy()

    await expect(copy('node-1')).resolves.toBe(true)
    expect(copyText).toHaveBeenCalledWith('node-1')
    expect(success).toHaveBeenCalledWith('已复制')
    expect(error).not.toHaveBeenCalled()
  })

  it('支持自定义成功/失败文案', async () => {
    const { success, error } = spyMessages()
    const { copy } = useCopy()

    copyText.mockResolvedValue(true)
    await copy('abc', '已复制节点 ID')
    expect(success).toHaveBeenCalledWith('已复制节点 ID')

    copyText.mockResolvedValue(false)
    await copy('abc', '已复制节点 ID', '复制失败：权限被拒')
    expect(error).toHaveBeenCalledWith('复制失败：权限被拒')
  })

  it('复制失败：返回 false 并给出默认失败提示', async () => {
    const { success, error } = spyMessages()
    copyText.mockResolvedValue(false)
    const { copy } = useCopy()

    await expect(copy('abc')).resolves.toBe(false)
    expect(error).toHaveBeenCalledWith(DEFAULT_FAIL)
    expect(success).not.toHaveBeenCalled()
  })

  it('空字符串直接返回 false，不调用剪贴板也不提示', async () => {
    const { success, error } = spyMessages()
    const { copy } = useCopy()

    await expect(copy('')).resolves.toBe(false)
    expect(copyText).not.toHaveBeenCalled()
    expect(success).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
  })
})
