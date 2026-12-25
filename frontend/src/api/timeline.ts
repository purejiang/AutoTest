// 运行报表查询接口（契约 §7.5.1）
import { keepPreviousData, useQuery } from '@tanstack/vue-query'
import { computed, toValue, type MaybeRefOrGetter } from 'vue'

import type { RunTimeline, TimelineKind } from '@/features/runs/timeline/types'

import { get } from './client'

export interface TimelineQueryParams {
  from?: string
  to?: string
  layers?: string
  buckets?: number
  logcat_limit?: number
  logcat_cursor?: string | null
  logcat_q?: string | null
  network_limit?: number
  network_cursor?: string | null
  network_host?: string | null
  network_result?: string | null
  kind?: TimelineKind | null
}

export const timelineKeys = {
  all: ['run-timeline'] as const,
  detail: (runId: number, params: TimelineQueryParams) =>
    [...timelineKeys.all, runId, params] as const,
}

export function useRunTimeline(
  runId: MaybeRefOrGetter<number | undefined>,
  params: MaybeRefOrGetter<TimelineQueryParams> = {},
) {
  const resolvedId = computed(() => toValue(runId))
  const resolvedParams = computed(() => toValue(params))
  const enabled = computed(
    () => typeof resolvedId.value === 'number' && Number.isFinite(resolvedId.value) && resolvedId.value > 0,
  )
  return useQuery({
    queryKey: computed(() => timelineKeys.detail(resolvedId.value ?? 0, resolvedParams.value)),
    queryFn: ({ signal }) =>
      get<RunTimeline>(`/runs/${resolvedId.value}/timeline`, {
        signal,
        query: {
          from: resolvedParams.value.from,
          to: resolvedParams.value.to,
          layers: resolvedParams.value.layers,
          buckets: resolvedParams.value.buckets,
          logcat_limit: resolvedParams.value.logcat_limit,
          logcat_cursor: resolvedParams.value.logcat_cursor ?? undefined,
          logcat_q: resolvedParams.value.logcat_q ?? undefined,
          network_limit: resolvedParams.value.network_limit,
          network_cursor: resolvedParams.value.network_cursor ?? undefined,
          network_host: resolvedParams.value.network_host ?? undefined,
          network_result: resolvedParams.value.network_result ?? undefined,
          kind: resolvedParams.value.kind ?? undefined,
        },
      }),
    enabled,
    staleTime: 0,
    // 切换选窗/缩放时保留上一次数据避免闪空白；慢响应由 signal 取消、不会回写新选择。
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: false,
  })
}
