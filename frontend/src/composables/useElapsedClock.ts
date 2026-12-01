// 只读实时耗时：按时间源重算、整秒对齐刷新、暂停冻结、固定值优先。
// 用于运行/录制等“正在发生”的计时；已结束的实测时长继续用 formatDuration。
import {
  computed,
  onScopeDispose,
  ref,
  toValue,
  watch,
  type ComputedRef,
  type MaybeRefOrGetter,
} from 'vue'

import { formatElapsedClock } from '@/lib/format'

export type TimeInput = string | number | Date | null | undefined

export interface ElapsedClockOptions {
  startedAt?: MaybeRefOrGetter<TimeInput>
  running?: MaybeRefOrGetter<boolean>
  /** 起始点之前已经累计的毫秒数（例如跨组件恢复）。 */
  accumulatedMs?: MaybeRefOrGetter<number | null | undefined>
  /** 已结束的固定耗时；有值时优先展示，不再计时。 */
  fixedMs?: MaybeRefOrGetter<number | null | undefined>
}

export interface ElapsedClock {
  elapsed: ComputedRef<number>
  text: ComputedRef<string>
}

function parseTime(value: TimeInput): number | null {
  if (value === null || value === undefined) return null
  const ms = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : null
}

export function useElapsedClock(options: ElapsedClockOptions): ElapsedClock {
  const running = computed(() => Boolean(toValue(options.running ?? true)))
  const startMs = computed(() => parseTime(toValue(options.startedAt)))
  const baseMs = computed(() => numberOrNull(toValue(options.accumulatedMs)) ?? 0)
  const fixedMs = computed(() => numberOrNull(toValue(options.fixedMs)))

  const now = ref(Date.now())
  let timer: number | undefined
  let pausedAt: number | null = null
  let pausedTotal = 0

  function stopTimer(): void {
    if (timer !== undefined) {
      window.clearTimeout(timer)
      timer = undefined
    }
  }

  function schedule(): void {
    if (timer !== undefined || !running.value || fixedMs.value !== null || startMs.value === null) return
    // 对齐到下一个整秒，避免 0.1s 空转和秒数跳变。
    const delay = 1000 - (Date.now() % 1000)
    timer = window.setTimeout(() => {
      timer = undefined
      now.value = Date.now()
      schedule()
    }, delay)
  }

  function sync(): void {
    if (fixedMs.value !== null || !running.value || startMs.value === null) {
      stopTimer()
      return
    }
    now.value = Date.now()
    schedule()
  }

  watch(
    running,
    (value) => {
      if (!value) {
        if (pausedAt === null) {
          pausedAt = Date.now()
          now.value = pausedAt
        }
        stopTimer()
        return
      }
      if (pausedAt !== null) {
        pausedTotal += Math.max(0, Date.now() - pausedAt)
        pausedAt = null
      }
      sync()
    },
    { immediate: true },
  )

  watch([startMs, fixedMs], () => {
    pausedAt = null
    pausedTotal = 0
    if (running.value) sync()
    else {
      pausedAt = Date.now()
      now.value = pausedAt
      stopTimer()
    }
  })

  const elapsed = computed(() => {
    const fixed = fixedMs.value
    if (fixed !== null) return fixed
    const start = startMs.value
    if (start === null) return baseMs.value
    const end = running.value ? now.value : (pausedAt ?? now.value)
    return baseMs.value + Math.max(0, end - start - pausedTotal)
  })

  const text = computed(() => formatElapsedClock(elapsed.value))

  function onVisibility(): void {
    if (document.visibilityState === 'visible' && running.value && fixedMs.value === null) {
      now.value = Date.now()
      schedule()
    }
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility)
  }
  onScopeDispose(() => {
    stopTimer()
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibility)
    }
  })

  return { elapsed, text }
}
