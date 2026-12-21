// 运行 / 步骤 / 事件 / 控制 hooks（契约 §7.3）
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/vue-query'
import dayjs from 'dayjs'
import { computed, toValue, type MaybeRefOrGetter } from 'vue'

import { isActiveRunStatus } from '@/lib/runStatus'
import type { BulkDeleteResult, Run, RunDetail, RunEvent } from '@/types/api'

import { del, get, itemsOf, post, totalOf, type ItemsLike } from './client'

export interface RunListParams {
  status?: string
  script_id?: string
  limit?: number
  offset?: number
}

export interface StartRunPayload {
  script_id: string
  serial?: string
  variables?: Record<string, string>
  debug?: { step_mode?: boolean; breakpoints?: string[] }
}

export interface RunEventsParams {
  sinceSeq?: number
  limit?: number
  enabled?: boolean
}

export interface DebugPayload {
  action: 'step' | 'continue' | 'run_from'
  step_id?: string
}

export interface ResumePayload {
  ack?: boolean
}

export type ResumeCheckResult = Record<string, unknown>

export interface RunListResult {
  items: Run[]
  total: number
}

export interface RunEventsResult {
  items: RunEvent[]
  total: number
}

/** GET /runs/stats：时间区间内的运行聚合（控制台今日概览）。 */
export interface RunRangeStats {
  since: string
  until: string
  runs: number
  scripts: number
  finished: number
  succeeded: number
  success_rate: number | null
  average_duration_ms: number | null
}

export const runKeys = {
  all: ['runs'] as const,
  lists: () => [...runKeys.all, 'list'] as const,
  list: (params: RunListParams) => [...runKeys.lists(), params] as const,
  detail: (id: number) => [...runKeys.all, 'detail', id] as const,
  events: (id: number, params: RunEventsParams) => [...runKeys.all, 'events', id, params] as const,
}

// ---------------------------------------------------------------- 查询

export function useRuns(
  params: MaybeRefOrGetter<RunListParams> = {},
  options: { refetchInterval?: number | false } = {},
) {
  const resolved = computed(() => toValue(params))
  return useQuery({
    queryKey: computed(() => runKeys.list(resolved.value)),
    queryFn: async ({ signal }) => {
      const raw = await get<ItemsLike<Run>>('/runs', {
        signal,
        query: {
          status: resolved.value.status,
          script_id: resolved.value.script_id,
          limit: resolved.value.limit,
          offset: resolved.value.offset,
        },
      })
      return { items: itemsOf(raw), total: totalOf(raw) }
    },
    // 翻页时保留上一页 data/total，避免 total 瞬时为 0 让 el-pagination 把页码夹回 1。
    placeholderData: keepPreviousData,
    refetchInterval: options.refetchInterval ?? 5000,
    staleTime: 2000,
  })
}

export function useTodayRunStats() {
  return useQuery({
    queryKey: [...runKeys.all, 'stats', 'today'] as const,
    queryFn: ({ signal }) => {
      const start = dayjs().startOf('day')
      const end = start.add(1, 'day')
      return get<RunRangeStats>('/runs/stats', {
        signal,
        query: { since: start.toISOString(), until: end.toISOString() },
      })
    },
    refetchInterval: 5000,
    staleTime: 2000,
  })
}

export function useActiveRun(
  serial: MaybeRefOrGetter<string | null | undefined>,
  options: { enabled?: MaybeRefOrGetter<boolean> } = {},
) {
  const resolvedSerial = computed(() => toValue(serial) ?? '')
  const enabled = computed(() => Boolean(resolvedSerial.value) && toValue(options.enabled ?? true))
  return useQuery({
    queryKey: computed(() => [...runKeys.all, 'active', resolvedSerial.value] as const),
    queryFn: ({ signal }) =>
      get<{ run: Run | null }>('/runs/active', {
        signal,
        query: { serial: resolvedSerial.value || undefined },
      }),
    enabled,
    staleTime: 0,
  })
}

/**
 * 全局活跃运行（不带 serial）：状态栏用。
 * 与 useActiveRun 分开是因为后者在没选设备时禁用；状态栏要跨页面反映真实执行状态。
 */
export function useGlobalActiveRun(options: { enabled?: MaybeRefOrGetter<boolean> } = {}) {
  return useQuery({
    queryKey: [...runKeys.all, 'active', 'global'] as const,
    queryFn: ({ signal }) => get<{ run: Run | null }>('/runs/active', { signal }),
    enabled: computed(() => toValue(options.enabled ?? true)),
    refetchInterval: 5000,
    staleTime: 0,
    // 状态栏轮询：离线时由状态栏显示「后端离线」，不再叠加全局 toast。
    meta: { suppressError: true },
  })
}

export function useRun(id: MaybeRefOrGetter<number | undefined>) {
  const resolved = computed(() => toValue(id))
  const enabled = computed(() => typeof resolved.value === 'number' && Number.isFinite(resolved.value))
  return useQuery({
    queryKey: computed(() => runKeys.detail(resolved.value ?? 0)),
    queryFn: ({ signal }) => get<RunDetail>(`/runs/${resolved.value}`, { signal }),
    enabled,
    refetchInterval: (query) => {
      const data = query.state.data
      return data && isActiveRunStatus(data.status) ? 3000 : false
    },
    staleTime: 1000,
  })
}

export function useRunEvents(id: MaybeRefOrGetter<number | undefined>, params: RunEventsParams = {}) {
  const resolved = computed(() => toValue(id))
  const sinceSeq = params.sinceSeq ?? 0
  const limit = params.limit ?? 500
  return useQuery({
    queryKey: computed(() => runKeys.events(resolved.value ?? 0, { sinceSeq, limit })),
    queryFn: async ({ signal }) => {
      const raw = await get<ItemsLike<RunEvent>>(`/runs/${resolved.value}/events`, {
        signal,
        query: { since_seq: sinceSeq, limit },
      })
      return { items: itemsOf(raw), total: totalOf(raw) }
    },
    enabled: computed(
      () =>
        typeof resolved.value === 'number' && Number.isFinite(resolved.value) && (params.enabled ?? true),
    ),
    staleTime: 0,
  })
}

// ---------------------------------------------------------------- 失效

function invalidateRun(queryClient: ReturnType<typeof useQueryClient>, runId: MaybeRefOrGetter<number | undefined>): void {
  void queryClient.invalidateQueries({ queryKey: runKeys.all })
  const id = toValue(runId)
  if (typeof id === 'number') {
    void queryClient.invalidateQueries({ queryKey: runKeys.detail(id) })
  }
}

function requireRunId(id: number | undefined): number {
  if (typeof id !== 'number' || !Number.isFinite(id)) throw new Error('run id 未就绪')
  return id
}

// ---------------------------------------------------------------- 变更

export function useStartRun() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (payload: StartRunPayload) => post<Run>('/runs', payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: runKeys.all })
    },
  })
}

export function usePauseRun(runId: MaybeRefOrGetter<number | undefined>) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => post<unknown>(`/runs/${requireRunId(toValue(runId))}/pause`),
    onSuccess: () => invalidateRun(queryClient, runId),
  })
}

export function useResumeCheck(runId: MaybeRefOrGetter<number | undefined>) {
  return useMutation({
    mutationFn: () => post<ResumeCheckResult>(`/runs/${requireRunId(toValue(runId))}/resume-check`),
  })
}

export function useResumeRun(runId: MaybeRefOrGetter<number | undefined>) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (payload: ResumePayload) =>
      post<unknown>(`/runs/${requireRunId(toValue(runId))}/resume`, {
        ack: payload.ack ?? true,
        resume_kind: 'hot',
      }),
    onSuccess: () => invalidateRun(queryClient, runId),
  })
}

export function useStopRun(runId: MaybeRefOrGetter<number | undefined>) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => post<unknown>(`/runs/${requireRunId(toValue(runId))}/stop`),
    onSuccess: () => invalidateRun(queryClient, runId),
  })
}

export function useDebugRun(runId: MaybeRefOrGetter<number | undefined>) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (payload: DebugPayload) => post<unknown>(`/runs/${requireRunId(toValue(runId))}/debug`, payload),
    onSuccess: () => invalidateRun(queryClient, runId),
  })
}

export function useDeleteRun() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: number) => del<unknown>(`/runs/${id}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: runKeys.all })
    },
  })
}

export function useBulkDeleteRuns() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (ids: number[]) => post<BulkDeleteResult<number>>('/runs/bulk-delete', { ids }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: runKeys.all })
    },
  })
}
