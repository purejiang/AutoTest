// 录制转脚本的“节点范围”纯逻辑：payload、计数、默认脚本名、摘要。
// 组件只负责渲染，范围规则集中在这里，便于单测。

import type { ConvertRecordingPayload } from '@/api/recordings'

export type ConvertScopeKind = 'all' | 'selected' | 'range'

export interface ConvertScope {
  kind: ConvertScopeKind
  /** 仅 range 模式使用：闭区间，1-based；默认取已加载节点的首末 seq。 */
  seqFrom: number
  seqTo: number
}

export interface ScopedEvent {
  seq: number
}

export interface ConvertScopeContext {
  /** 已加载的节点（最多 MAX_EVENTS 条）；勾选/区间只覆盖这里。 */
  events: ReadonlyArray<ScopedEvent>
  selectedEvents: ReadonlyArray<ScopedEvent>
  /** 后端权威事件数（可能大于 events.length）。 */
  total: number
}

export type ConvertScopeRequest = Pick<ConvertRecordingPayload, 'include_seqs' | 'seq_from' | 'seq_to'>

export function defaultRange(events: ReadonlyArray<ScopedEvent>): { from: number; to: number } {
  if (events.length === 0) return { from: 1, to: 1 }
  let from = events[0]!.seq
  let to = events[0]!.seq
  for (const event of events) {
    if (event.seq < from) from = event.seq
    if (event.seq > to) to = event.seq
  }
  return { from, to }
}

export function scopeCount(scope: ConvertScope, context: ConvertScopeContext): number {
  if (scope.kind === 'all') return Math.max(0, context.total)
  if (scope.kind === 'selected') return new Set(context.selectedEvents.map((event) => event.seq)).size
  if (scope.seqFrom > scope.seqTo) return 0
  return context.events.filter((event) => event.seq >= scope.seqFrom && event.seq <= scope.seqTo).length
}

export function scopeRequest(
  scope: ConvertScope,
  selectedEvents: ReadonlyArray<ScopedEvent>,
): ConvertScopeRequest {
  if (scope.kind === 'selected') {
    const seqs = [...new Set(selectedEvents.map((event) => event.seq))].sort((a, b) => a - b)
    return { include_seqs: seqs }
  }
  if (scope.kind === 'range') {
    return { seq_from: scope.seqFrom, seq_to: scope.seqTo }
  }
  return {}
}

export function scopeIsValid(scope: ConvertScope, count: number): boolean {
  if (!Number.isInteger(scope.seqFrom) || !Number.isInteger(scope.seqTo)) return false
  if (scope.kind === 'range' && (scope.seqFrom < 1 || scope.seqTo < scope.seqFrom)) return false
  return count > 0
}

export function scopeSummary(scope: ConvertScope, count: number): string {
  if (scope.kind === 'all') return `共 ${count} 个节点`
  if (scope.kind === 'selected') return `已选中 ${count} 个节点`
  return `seq ${scope.seqFrom}–${scope.seqTo} · ${count} 个节点`
}

export function defaultScriptName(base: string, scope: ConvertScope, count: number): string {
  const name = base.trim() || '录制'
  if (scope.kind === 'selected') return `${name} #${count}个节点`
  if (scope.kind === 'range') return `${name} #${scope.seqFrom}-${scope.seqTo}`
  return `${name} 脚本`
}
