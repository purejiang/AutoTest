// 控制台运行队列状态（Pinia）：只存队列内容 + 选中项 + 队列运行状态。
// 纯状态机在 features/console/lib/queue.ts；执行器由 layouts/AppLayout.vue 持有，跨路由保持队列推进。
//
// localStorage 只持久化「队列内容 + 选中项」，不持久化运行状态：
// 刷新页面后执行器已经不存在，恢复出来的队列必须回到全部待运行，避免假的“运行中”。
import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'

import {
  addQueueItems,
  clearQueue,
  isQueueActiveState,
  nextPendingItem,
  moveQueueItem,
  normalizePersistedItems,
  queueCounts,
  queuePercent,
  removeQueueItem,
  resetQueueItems,
  setItemStatus,
  skipPendingQueueItems,
  updateQueueItem,
  type QueueItem,
  type QueueItemInput,
  type QueueItemStatus,
  type QueueRunState,
} from '@/features/console/lib/queue'

export const RUN_QUEUE_STORAGE_KEY = 'autotest.console.run-queue.v1'

interface PersistedQueue {
  version: 1
  items: QueueItem[]
  selectedUid: string | null
}

function readPersisted(): { items: QueueItem[]; selectedUid: string | null } {
  try {
    const raw = window.localStorage.getItem(RUN_QUEUE_STORAGE_KEY)
    if (!raw) return { items: [], selectedUid: null }
    const parsed = JSON.parse(raw) as Partial<PersistedQueue> | null
    const items = normalizePersistedItems(parsed?.items)
    const selectedUid =
      typeof parsed?.selectedUid === 'string' && items.some((item) => item.uid === parsed.selectedUid)
        ? parsed.selectedUid
        : (items[0]?.uid ?? null)
    return { items, selectedUid }
  } catch {
    // 隐私模式 / 损坏 JSON：从空队列开始
    return { items: [], selectedUid: null }
  }
}

function writePersisted(items: QueueItem[], selectedUid: string | null): void {
  try {
    const payload: PersistedQueue = { version: 1, items, selectedUid }
    window.localStorage.setItem(RUN_QUEUE_STORAGE_KEY, JSON.stringify(payload))
  } catch {
    // 存不下就只在本次会话生效
  }
}

export const useRunQueueStore = defineStore('runQueue', () => {
  const persisted = readPersisted()

  const items = ref<QueueItem[]>(persisted.items)
  const selectedUid = ref<string | null>(persisted.selectedUid)
  /** 'idle' 表示没有队列运行；运行状态由执行器维护。 */
  const status = ref<QueueRunState>('idle')
  /** 当前正在跑（或刚跑完、监控仍显示）的队列项。 */
  const currentUid = ref<string | null>(null)

  const selectedItem = computed<QueueItem | null>(() => {
    const direct = items.value.find((item) => item.uid === selectedUid.value)
    if (direct) return direct
    return items.value[0] ?? null
  })
  const currentItem = computed<QueueItem | null>(
    () => items.value.find((item) => item.uid === currentUid.value) ?? null,
  )
  const counts = computed(() => queueCounts(items.value))
  const percent = computed(() => queuePercent(items.value))
  const hasRunnable = computed(() => nextPendingItem(items.value) !== null)
  const isActive = computed(() => isQueueActiveState(status.value))
  /** 运行中锁设备/锁队列：只有空闲或终态才允许编辑。 */
  const canEdit = computed(() => !isActive.value)
  const isEmpty = computed(() => items.value.length === 0)

  function select(uid: string): void {
    if (items.value.some((item) => item.uid === uid)) selectedUid.value = uid
  }

  function selectScript(scriptId: string): void {
    const target = items.value.find((item) => item.scriptId === scriptId)
    if (target) selectedUid.value = target.uid
  }

  function add(inputs: readonly QueueItemInput[]): QueueItem[] {
    // 运行中锁队列：控制台 UI 已禁用入口，脚本页/编辑器跨页面调用时仍要兜底。
    if (isActive.value) return []
    const before = new Set(items.value.map((item) => item.uid))
    items.value = addQueueItems(items.value, inputs)
    const added = items.value.filter((item) => !before.has(item.uid))
    if (!selectedUid.value || !items.value.some((item) => item.uid === selectedUid.value)) {
      selectedUid.value = added[0]?.uid ?? items.value[0]?.uid ?? null
    }
    return added
  }

  function remove(uid: string): void {
    const target = items.value.find((item) => item.uid === uid)
    if (!target || target.status === 'running') return
    const index = items.value.findIndex((item) => item.uid === uid)
    items.value = removeQueueItem(items.value, uid)
    if (selectedUid.value === uid) {
      const next = items.value[Math.min(index, items.value.length - 1)]
      selectedUid.value = next?.uid ?? null
    }
    if (currentUid.value === uid) currentUid.value = null
  }

  /** 上移/下移队列项（delta = -1 / +1）：顺序就是执行顺序，运行中禁止调整。 */
  function move(uid: string, delta: number): void {
    if (isActive.value) return
    items.value = moveQueueItem(items.value, uid, delta)
  }

  function clear(): void {
    if (isActive.value) return
    items.value = clearQueue()
    selectedUid.value = null
    currentUid.value = null
    status.value = 'idle'
  }

  function setItemVariables(uid: string, variables: Record<string, string>): void {
    items.value = updateQueueItem(items.value, uid, { variables: { ...variables } })
  }

  function setStatus(next: QueueRunState): void {
    status.value = next
  }

  function setItem(uid: string, statusValue: QueueItemStatus): void {
    items.value = setItemStatus(items.value, uid, statusValue)
  }

  /** 运行结束时用实际叶子节点数校正快照，避免队列总进度按旧/缺失的 stepCount 计算。 */
  function setItemStepCount(uid: string, stepCount: number): void {
    const next = Math.max(0, Math.round(stepCount))
    if (!Number.isFinite(next)) return
    items.value = updateQueueItem(items.value, uid, { stepCount: next })
  }

  function setCurrent(uid: string | null): void {
    currentUid.value = uid
    // 执行到哪一项就选中哪一项：运行变量/参数面板跟着当前脚本走。
    if (uid && items.value.some((item) => item.uid === uid)) selectedUid.value = uid
  }

  function resetStatuses(): void {
    items.value = resetQueueItems(items.value)
    currentUid.value = null
    status.value = 'idle'
  }

  /** fail-fast：把尚未开始的项标为已取消（脚本仍留在队列里，可重新运行）。 */
  function skipPending(): void {
    items.value = skipPendingQueueItems(items.value)
  }

  // 内容变化即写盘：刷新后恢复队列（顺序 / 变量 / 选中项）。
  watch(
    [items, selectedUid] as const,
    ([nextItems, nextSelected]) => writePersisted(nextItems, nextSelected),
    { deep: true },
  )

  return {
    items,
    selectedUid,
    status,
    currentUid,
    selectedItem,
    currentItem,
    counts,
    percent,
    hasRunnable,
    isActive,
    canEdit,
    isEmpty,
    select,
    selectScript,
    add,
    remove,
    move,
    clear,
    setItemVariables,
    setStatus,
    setItem,
    setItemStepCount,
    setCurrent,
    resetStatuses,
    skipPending,
  }
})
