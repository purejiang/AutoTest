// 复制交互（跨 feature）：统一「空值忽略 + 成功/失败 ElMessage」的反馈。
// 真正的剪贴板能力在 lib/clipboard（含 execCommand 回退），这里只做文案与返回值。
import { ElMessage } from 'element-plus'

import { copyText } from '@/lib/clipboard'

export interface UseCopy {
  copy: (value: string, okText?: string, failText?: string) => Promise<boolean>
}

export function useCopy(): UseCopy {
  async function copy(
    value: string,
    okText = '已复制',
    failText = '复制失败，请检查浏览器剪贴板权限',
  ): Promise<boolean> {
    // 空值没有可复制的内容，静默返回 false，避免无意义的失败提示。
    if (!value) return false
    const ok = await copyText(value)
    if (ok) ElMessage.success(okText)
    else ElMessage.error(failText)
    return ok
  }

  return { copy }
}
