import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, nextTick, ref, type Ref } from 'vue'

import { get } from './client'
import { useRecordings } from './recordings'
import { useRuns } from './runs'
import { useScripts } from './scripts'

vi.mock('./client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./client')>()
  return { ...actual, get: vi.fn() }
})

const getMock = vi.mocked(get)

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function listResponse(total: number) {
  return { items: [], total }
}

function mountList(hook: (params: Ref<{ limit: number; offset: number }>) => unknown) {
  const params = ref({ limit: 20, offset: 0 })
  const Harness = defineComponent({
    setup() {
      const query = hook(params) as { data: Ref<{ total?: number } | undefined> }
      return { query }
    },
    template: '<div class="total">{{ query.data.value?.total ?? "none" }}</div>',
  })
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  })
  const wrapper = mount(Harness, {
    global: { plugins: [[VueQueryPlugin, { queryClient }]] },
  })
  return { wrapper, params, queryClient }
}

const cases = [
  {
    name: 'useScripts',
    hook: (params: Ref<{ limit: number; offset: number }>) => useScripts(params),
  },
  {
    name: 'useRuns',
    hook: (params: Ref<{ limit: number; offset: number }>) => useRuns(params, { refetchInterval: false }),
  },
  {
    name: 'useRecordings',
    hook: (params: Ref<{ limit: number; offset: number }>) =>
      useRecordings(params, { refetchInterval: false }),
  },
]

describe.each(cases)('$name pagination', ({ hook }) => {
  afterEach(() => {
    getMock.mockReset()
  })

  it('keeps the previous total while the next offset request is in flight', async () => {
    const first = deferred<unknown>()
    const second = deferred<unknown>()
    getMock.mockReturnValueOnce(first.promise as never).mockReturnValueOnce(second.promise as never)

    const { wrapper, params, queryClient } = mountList(hook)
    first.resolve(listResponse(29))
    await flushPromises()
    expect(wrapper.text()).toBe('29')

    params.value = { limit: 20, offset: 20 }
    await nextTick()
    await nextTick()
    // keepPreviousData：新 key 还没有 data 时仍保留上一页 total，el-pagination 不会夹回第 1 页。
    expect(wrapper.text()).toBe('29')
    expect(getMock).toHaveBeenCalledTimes(2)
    expect(getMock.mock.calls[1]?.[1]).toMatchObject({ query: { offset: 20 } })

    second.resolve(listResponse(29))
    await flushPromises()
    expect(wrapper.text()).toBe('29')
    wrapper.unmount()
    queryClient.clear()
  })
})
