// 录制/物理触摸在镜像上的短期落点标记：按 serial 隔离、TTL 自动过期。
// 只用于视觉反馈，不参与输入注入。
import { defineStore } from 'pinia'

export interface LiveMarker {
  id: string
  kind: string
  x?: number
  y?: number
  from?: { x: number; y: number }
  to?: { x: number; y: number }
  label: string
  expiresAt: number
}

const TTL_MS = 1800
const MAX_PER_SERIAL = 16

export const useLiveMarkersStore = defineStore('liveMarkers', {
  state: () => ({
    bySerial: {} as Record<string, LiveMarker[]>,
  }),
  actions: {
    push(serial: string, marker: Omit<LiveMarker, 'id' | 'expiresAt'>, ttlMs = TTL_MS): void {
      const key = String(serial || '').trim()
      if (!key) return
      const now = Date.now()
      const item: LiveMarker = {
        ...marker,
        id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
        expiresAt: now + Math.max(300, ttlMs),
      }
      const current = (this.bySerial[key] ?? []).filter((entry) => entry.expiresAt > now)
      current.push(item)
      this.bySerial[key] = current.slice(-MAX_PER_SERIAL)
      window.setTimeout(() => this.prune(key), Math.max(300, ttlMs) + 30)
    },
    prune(serial: string): void {
      const now = Date.now()
      const current = (this.bySerial[serial] ?? []).filter((entry) => entry.expiresAt > now)
      if (current.length > 0) this.bySerial[serial] = current
      else delete this.bySerial[serial]
    },
    markersFor(serial: string | null | undefined): LiveMarker[] {
      if (!serial) return []
      const now = Date.now()
      return (this.bySerial[serial] ?? []).filter((entry) => entry.expiresAt > now)
    },
    clear(serial: string): void {
      delete this.bySerial[serial]
    },
  },
})
