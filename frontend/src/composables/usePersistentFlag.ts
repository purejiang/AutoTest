// localStorage 布尔开关：统一处理 '1'/'0' 编码、隐私模式/禁用 storage 的降级。
// 返回可写 computed，模板里可直接 v-model；写入时同步持久化。
//
// 同一个 key 可能被多个组件同时使用（镜像头「显示」菜单 / 设置页「触控与同步」），
// 因此这里维护 key → refs 的注册表：任一处写入，同页面其它实例立即同步；跨标签页
// 通过 storage 事件同步。避免「设置页关了、控制台还显示」这类各自持有旧状态的问题。
import { computed, onScopeDispose, ref, type Ref, type WritableComputedRef } from 'vue'

const registry = new Map<string, Set<Ref<boolean>>>()

function readStoredFlag(key: string, defaultValue: boolean): boolean {
  try {
    const stored = window.localStorage.getItem(key)
    if (stored === '0') return false
    if (stored === '1') return true
  } catch {
    // 隐私模式 / 禁用 storage：用默认值
  }
  return defaultValue
}

function writeStoredFlag(key: string, value: boolean): void {
  try {
    window.localStorage.setItem(key, value ? '1' : '0')
  } catch {
    // 存不下就只在本次会话生效
  }
}

export function usePersistentFlag(key: string, defaultValue = true): WritableComputedRef<boolean> {
  const value = ref(readStoredFlag(key, defaultValue))
  let bucket = registry.get(key)
  if (!bucket) {
    bucket = new Set()
    registry.set(key, bucket)
  }
  bucket.add(value)
  const peers = bucket

  // 其它标签页写 localStorage 时同步（当前页写入由下方 setter 同步）。
  let onStorage: ((event: StorageEvent) => void) | null = null
  if (typeof window !== 'undefined') {
    onStorage = (event: StorageEvent) => {
      if (event.key !== key) return
      if (event.newValue === '1') value.value = true
      else if (event.newValue === '0') value.value = false
      else value.value = defaultValue
    }
    window.addEventListener('storage', onStorage)
  }

  if (typeof window !== 'undefined') {
    try {
      onScopeDispose(() => {
        peers.delete(value)
        if (onStorage) window.removeEventListener('storage', onStorage)
      })
    } catch {
      // 非组件作用域（纯函数测试）里忽略
    }
  }

  return computed({
    get: () => value.value,
    set: (next: boolean) => {
      for (const peer of peers) peer.value = next
      writeStoredFlag(key, next)
    },
  })
}
