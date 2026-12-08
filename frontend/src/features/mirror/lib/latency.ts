// 帧到达时间追踪：把 WebSocket 收包时间带到解码后的 VideoFrame 上，供渲染器算
// “收到帧 → 画布呈现”的端到端延迟。
//
// 为什么要按 pts 而不是只看最后一帧：解码队列可能积压，onFrame 输出的帧不一定对应
// 最近一次到达；按 pts 精确配对才能避免把“新帧刚到手”的延迟算到旧帧上。
// 时间戳在重连/服务端重启后可能回退或重复，所以取不到精确值时回退最近一次到达时间。

const DEFAULT_LIMIT = 240

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

function normalizeTimestamp(value: number): number | null {
  const rounded = Math.round(Number(value))
  return Number.isFinite(rounded) ? rounded : null
}

export class FrameLatencyTracker {
  private readonly limit: number
  private readonly received = new Map<number, number>()
  private latest = 0

  constructor(limit = DEFAULT_LIMIT) {
    this.limit = Math.max(1, Math.trunc(limit))
  }

  /** 记录一帧（pts_us）到达本机的时间。 */
  record(ptsUs: number, now = nowMs()): void {
    const key = normalizeTimestamp(ptsUs)
    if (key === null) return
    this.received.set(key, now)
    this.latest = now
    while (this.received.size > this.limit) {
      const oldest = this.received.keys().next().value
      if (oldest === undefined) break
      this.received.delete(oldest)
    }
  }

  /**
   * 取回解码帧对应的到达时间。
   * - 精确命中：删除该条，返回记录值；
   * - 未命中：返回 fallback；再退回最近一次到达时间；都没有返回 null。
   */
  takeReceivedAt(timestamp: number, fallback?: number): number | null {
    const key = normalizeTimestamp(timestamp)
    if (key !== null) {
      const exact = this.received.get(key)
      if (exact !== undefined) {
        this.received.delete(key)
        return exact
      }
    }
    if (fallback !== undefined && Number.isFinite(fallback)) return fallback
    return this.latest > 0 ? this.latest : null
  }

  clear(): void {
    this.received.clear()
    this.latest = 0
  }

  get size(): number {
    return this.received.size
  }
}
