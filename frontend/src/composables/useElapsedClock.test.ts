import { effectScope, nextTick, ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useElapsedClock } from './useElapsedClock'

describe('useElapsedClock', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-30T10:00:00+08:00'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('ticks at whole seconds and freezes on pause, excluding paused time', async () => {
    const scope = effectScope()
    const startedAt = new Date(Date.now() - 5_400).toISOString()
    const running = ref(true)
    const clock = scope.run(() => useElapsedClock({ startedAt, running }))!
    expect(clock.text.value).toBe('00:05')

    vi.advanceTimersByTime(1000)
    await nextTick()
    expect(clock.text.value).toBe('00:06')

    running.value = false
    await nextTick()
    expect(clock.text.value).toBe('00:06')
    vi.advanceTimersByTime(5000)
    await nextTick()
    expect(clock.text.value).toBe('00:06')

    running.value = true
    await nextTick()
    vi.advanceTimersByTime(1000)
    await nextTick()
    expect(clock.text.value).toBe('00:07')
    scope.stop()
  })

  it('prefers fixedMs and does not keep a timer', async () => {
    const scope = effectScope()
    const running = ref(true)
    const fixedMs = ref<number | null>(null)
    const clock = scope.run(() =>
      useElapsedClock({ startedAt: new Date(Date.now() - 5000).toISOString(), running, fixedMs }),
    )!
    expect(clock.text.value).toBe('00:05')
    vi.advanceTimersByTime(2000)
    await nextTick()
    expect(clock.text.value).toBe('00:07')

    fixedMs.value = 12_000
    await nextTick()
    expect(clock.text.value).toBe('00:12')
    vi.advanceTimersByTime(5000)
    await nextTick()
    expect(clock.text.value).toBe('00:12')
    scope.stop()
  })

  it('shows accumulated base when startedAt is missing', () => {
    const scope = effectScope()
    const clock = scope.run(() =>
      useElapsedClock({ startedAt: null, running: false, accumulatedMs: 65_000 }),
    )!
    expect(clock.text.value).toBe('01:05')
    scope.stop()
  })
})
