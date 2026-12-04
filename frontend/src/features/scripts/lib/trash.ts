// 回收站纯逻辑：剩余天数/文案、清空结果汇总（不依赖 Vue，便于单测）。
// 后端保留期 30 天，purge_at 由后端给出；这里只做展示计算，不做清理。

export const TRASH_RETENTION_DAYS = 30

const DAY_MS = 24 * 60 * 60 * 1000

/** purge_at 距 now 的剩余毫秒；无法解析返回 null，已过期返回 0。 */
export function trashRemainingMs(
  purgeAt: string | null | undefined,
  now: Date = new Date(),
): number | null {
  if (!purgeAt) return null
  const target = new Date(purgeAt).getTime()
  if (Number.isNaN(target)) return null
  return Math.max(0, target - now.getTime())
}

/** 剩余天数（向上取整，已过期/即将清理为 0）；无法解析返回 null。 */
export function trashRemainingDays(
  purgeAt: string | null | undefined,
  now: Date = new Date(),
): number | null {
  const remaining = trashRemainingMs(purgeAt, now)
  if (remaining === null) return null
  return Math.ceil(remaining / DAY_MS)
}

/** 列表项右侧文案：`3 天后永久删除` / `今天永久删除`；无 purges_at 返回 null 由调用方兜底。 */
export function trashRemainingLabel(
  purgeAt: string | null | undefined,
  now: Date = new Date(),
): string | null {
  const days = trashRemainingDays(purgeAt, now)
  if (days === null) return null
  if (days <= 0) return '今天永久删除'
  return `${days} 天后永久删除`
}

export type TrashFeedbackTone = 'success' | 'warning' | 'error'

export interface TrashFeedback {
  tone: TrashFeedbackTone
  message: string
}

/** 「清空回收站」/「永久删除」的结果汇总；failed 为仍被引用的条数。 */
export function trashEmptyFeedback(purged: number, failed: number): TrashFeedback {
  if (failed <= 0) {
    return { tone: 'success', message: `已永久删除 ${Math.max(0, purged)} 个脚本` }
  }
  if (purged <= 0) {
    return {
      tone: 'error',
      message: `${failed} 个脚本仍被其他脚本引用，未能永久删除`,
    }
  }
  return {
    tone: 'warning',
    message: `已永久删除 ${purged} 个；${failed} 个仍被引用，未删除`,
  }
}
