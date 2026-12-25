// 运行报表局部展示格式化：毫秒级时间、事件 payload 提取、节点错误文本。
import dayjs from 'dayjs'

import { runEventLabel, runEventTone, summarizeRunEvent, type Tone } from '@/lib/format'

/** 将文本按搜索词拆成普通/命中片段，供日志高亮渲染。 */
export function highlightParts(text: string, query: string): Array<{ text: string; match: boolean }> {
  if (!query) return [{ text, match: false }]
  const lower = text.toLowerCase()
  const needle = query.toLowerCase()
  const out: Array<{ text: string; match: boolean }> = []
  let pos = 0
  for (;;) {
    const found = lower.indexOf(needle, pos)
    if (found < 0) break
    if (found > pos) out.push({ text: text.slice(pos, found), match: false })
    out.push({ text: text.slice(found, found + needle.length), match: true })
    pos = found + needle.length
  }
  if (pos < text.length) out.push({ text: text.slice(pos), match: false })
  return out.length > 0 ? out : [{ text, match: false }]
}

/** 毫秒级时间（HH:mm:ss.SSS）：步骤常在几百毫秒内完成，秒级精度看不出起止。 */
export function formatTimeMs(value?: string | null): string {
  if (!value) return '—'
  const d = dayjs(value)
  return d.isValid() ? d.format('HH:mm:ss.SSS') : String(value)
}

/** 运行事件原始 payload：优先结构化 raw，兼容 text 为 JSON 字符串的旧数据。 */
export function eventPayload(item: Record<string, unknown>): Record<string, unknown> {
  if (item.raw && typeof item.raw === 'object' && !Array.isArray(item.raw)) {
    return item.raw as Record<string, unknown>
  }
  if (typeof item.text === 'string' && item.text.trim().startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(item.text)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      // 非 JSON 文本走兜底展示
    }
  }
  return {}
}

/** 节点错误摘要文本：兼容字符串或 {code, message} 结构。 */
export function stepErrorText(error: unknown): string {
  if (error === null || error === undefined || error === '') return ''
  if (typeof error === 'string') return error
  if (typeof error === 'object' && !Array.isArray(error)) {
    const message = (error as Record<string, unknown>).message
    if (typeof message === 'string' && message.trim()) return message
    try {
      return JSON.stringify(error)
    } catch {
      return String(error)
    }
  }
  return String(error)
}

export interface TimelineEventView {
  type: string
  label: string
  tone: Tone
  summary: string
  rawText: string
}

/** 时间轴证据里的运行事件行：复用运行详情的标签/配色/摘要口径，不直接铺 JSON 字符串。 */
export function timelineEventView(item: Record<string, unknown>): TimelineEventView {
  const type = String(item.event_type ?? '')
  const payload = eventPayload(item)
  const rawText = typeof item.text === 'string' ? item.text : ''
  const summarized = summarizeRunEvent({ type, payload })
  const summary = summarized && summarized !== '{}' ? summarized : rawText || type || '—'
  return {
    type,
    label: runEventLabel(type),
    tone: runEventTone(type, payload),
    summary,
    rawText,
  }
}
