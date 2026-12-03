// 录制自定义节点的页面级暂存：会话态标记 → 停止后转脚本弹窗。
// 只活在前端内存（刷新/离开丢失，延续上一轮行为）；按 recording id 分组，
// 用 reactive 让 session host（写入）和详情面板（读取/编辑）共享同一份。
import { reactive } from 'vue'

import type { CustomNodeDraft } from './customNodes'

const store = reactive<Record<string, CustomNodeDraft[]>>({})

export function getCustomNodeDrafts(recordingId: string): CustomNodeDraft[] {
  return (store[recordingId] ?? []).map((draft) => ({ ...draft }))
}

export function setCustomNodeDrafts(recordingId: string, drafts: ReadonlyArray<CustomNodeDraft>): void {
  store[recordingId] = drafts.map((draft) => ({ ...draft }))
}

export function addCustomNodeDraft(recordingId: string, draft: CustomNodeDraft): void {
  setCustomNodeDrafts(recordingId, [...getCustomNodeDrafts(recordingId), draft])
}

export function clearCustomNodeDrafts(recordingId: string): void {
  delete store[recordingId]
}
