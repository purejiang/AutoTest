import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, nextTick, ref } from 'vue'

import type { TimelineQueryParams } from './timeline'

import { TIMELINE_LAYERS_PARAM } from '@/features/runs/timeline/types'

import { get } from './client'
import { useRunTimeline, timelineKeys } from './timeline'

vi.mock('./client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./client')>()
  return { ...actual, get: vi.fn() }
})

const getMock = vi.mocked(get)

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

afterEach(() => getMock.mockReset())

describe('useRunTimeline', () => {
  it('uses backend layer group names, not metric names', () => {
    expect(TIMELINE_LAYERS_PARAM.split(',')).toEqual(
      expect.arrayContaining(['metrics', 'steps', 'device_state', 'network', 'logcat', 'screenshots', 'events']),
    )
  })

  it('passes AbortSignal and does not let a slow old window overwrite the new selection', async () => {
    const slow = deferred<{ selection: { start: string } }>()
    const fresh = deferred<{ selection: { start: string } }>()
    getMock
      .mockReturnValueOnce(slow.promise as never)
      .mockReturnValueOnce(fresh.promise as never)

    const params = ref<TimelineQueryParams>({ from: '2026-12-24T00:00:00.000Z', kind: 'full' })
    const Harness = defineComponent({
      setup() {
        const query = useRunTimeline(1, params)
        const start = () => (query.data.value as { selection?: { start?: string } } | undefined)?.selection?.start ?? 'none'
        return { start }
      },
      template: '<div class="start">{{ start() }}</div>',
    })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
    const wrapper = mount(Harness, { global: { plugins: [[VueQueryPlugin, { queryClient }]] } })
    await flushPromises()
    expect(getMock.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal)
    expect(getMock.mock.calls[0]?.[1]?.query).toMatchObject({ from: '2026-12-24T00:00:00.000Z', kind: 'full' })
    expect(timelineKeys.detail(1, params.value)).toHaveLength(3)

    params.value = { from: '2026-12-24T00:00:05.000Z', kind: 'bucket' }
    await nextTick()
    await nextTick()
    expect(getMock).toHaveBeenCalledTimes(2)
    expect(getMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)

    fresh.resolve({ selection: { start: '2026-12-24T00:00:05.000Z' } })
    await flushPromises()
    expect(wrapper.text()).toBe('2026-12-24T00:00:05.000Z')

    slow.resolve({ selection: { start: '2026-12-24T00:00:00.000Z' } })
    await flushPromises()
    expect(wrapper.text()).toBe('2026-12-24T00:00:05.000Z')
    wrapper.unmount()
    queryClient.clear()
  })
})
