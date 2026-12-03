// 列表多选（脚本 / 运行记录共用思路）：纯函数，不依赖 el-table 的 selection 状态。
// 复选框只报 id + checked，页面持有 selectedIds，避免「表格内部状态」与批量条不同步。

export type SelectionState = 'none' | 'some' | 'all'

/** 表头全选框状态：本页一条未选 none、全选 all、部分 some（indeterminate）。 */
export function selectionState(
  visibleIds: readonly string[],
  selectedIds: readonly string[],
): SelectionState {
  if (visibleIds.length === 0) return 'none'
  const selected = new Set(selectedIds)
  let count = 0
  for (const id of visibleIds) {
    if (selected.has(id)) count += 1
  }
  if (count === 0) return 'none'
  return count === visibleIds.length ? 'all' : 'some'
}

/** 勾选/取消单行；返回新数组，页面直接赋回 ref。 */
export function toggleSelection(
  selectedIds: readonly string[],
  id: string,
  checked: boolean,
): string[] {
  const next = new Set(selectedIds)
  if (checked) next.add(id)
  else next.delete(id)
  return [...next]
}

/** 全选/取消全选「当前可见（筛选后）行」，不影响其它页/被筛掉的残留选择。 */
export function toggleAllSelection(
  visibleIds: readonly string[],
  selectedIds: readonly string[],
  checked: boolean,
): string[] {
  const next = new Set(selectedIds)
  for (const id of visibleIds) {
    if (checked) next.add(id)
    else next.delete(id)
  }
  return [...next]
}