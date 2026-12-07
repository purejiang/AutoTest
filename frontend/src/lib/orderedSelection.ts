/**
 * 按「勾选顺序」把 id 列表映射回对象（脚本页批量运行 / 控制台添加脚本弹窗共用）。
 *
 * 勾选状态（`selectedIds` / `Set`）本身是按勾选先后维护的；直接 `items.filter(选中)` 会被
 * 重新排成列表顺序，导致「先勾 C 再勾 A，入队却变成 A、C」。这个函数保留勾选顺序，
 * 同时跳过不在当前列表里的陈留 id（筛选/翻页后可能残留）。
 */
export function orderedSelection<T extends { id: string }>(
  ids: readonly string[],
  items: readonly T[],
): T[] {
  const byId = new Map(items.map((item) => [item.id, item] as const))
  const picked: T[] = []
  for (const id of ids) {
    const item = byId.get(id)
    if (item) picked.push(item)
  }
  return picked
}
