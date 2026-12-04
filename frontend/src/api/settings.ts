// 设置 / 健康 / 维护 hooks（契约 §7.6 + §7.5 maintenance）
import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed, toValue, type MaybeRefOrGetter } from 'vue'

import type { HealthResponse, MaintenanceStats, SettingEntry, SettingsResponse } from '@/types/api'

import { del, get, post, put } from './client'
import { runKeys } from './runs'

export interface CleanupPayload {
  retention_days?: number
  dry_run?: boolean
}

export type CleanupResult = Record<string, unknown>

export type SettingSource = 'default' | 'file' | 'env'

/** GET /api/settings/scrcpy/options 的单项：设置 schema + 当前生效值/来源。 */
export interface ScrcpyOptionEntry extends SettingEntry {
  value: unknown
  source: SettingSource
}

/** 镜像参数白名单 + scrcpy-server 版本/内置 jar 信息（后端为唯一事实来源）。 */
export interface ScrcpyOptionsResponse {
  server_version: string
  codec: string
  jar: string
  jar_present: boolean
  items: ScrcpyOptionEntry[]
}

export const settingsKeys = {
  all: ['settings'] as const,
  detail: () => [...settingsKeys.all, 'detail'] as const,
  scrcpyOptions: () => [...settingsKeys.all, 'scrcpy-options'] as const,
  health: ['health'] as const,
  maintenance: ['maintenance'] as const,
}

// ---------------------------------------------------------------- 设置

export function useSettings() {
  return useQuery({
    queryKey: settingsKeys.detail(),
    queryFn: ({ signal }) => get<SettingsResponse>('/settings', { signal }),
    staleTime: 5000,
  })
}

/** scrcpy-server 版本/内置 jar 由后端返回，避免前端再写一份版本号。 */
export function useScrcpyOptions() {
  return useQuery({
    queryKey: settingsKeys.scrcpyOptions(),
    queryFn: ({ signal }) => get<ScrcpyOptionsResponse>('/settings/scrcpy/options', { signal }),
    staleTime: 60_000,
  })
}

export function useUpdateSettings() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (values: Record<string, unknown>) => put<SettingsResponse>('/settings', { values }),
    onSuccess: (data) => {
      queryClient.setQueryData(settingsKeys.detail(), data)
      void queryClient.invalidateQueries({ queryKey: settingsKeys.all })
      void queryClient.invalidateQueries({ queryKey: settingsKeys.health })
    },
  })
}

export function useResetSettings() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => post<SettingsResponse>('/settings/reset'),
    onSuccess: (data) => {
      queryClient.setQueryData(settingsKeys.detail(), data)
      void queryClient.invalidateQueries({ queryKey: settingsKeys.all })
    },
  })
}

export function useReloadSettings() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => post<SettingsResponse>('/settings/reload'),
    onSuccess: (data) => {
      queryClient.setQueryData(settingsKeys.detail(), data)
      void queryClient.invalidateQueries({ queryKey: settingsKeys.all })
      void queryClient.invalidateQueries({ queryKey: settingsKeys.health })
    },
  })
}

export function useDeleteSettingOverride() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (key: string) => del<unknown>(`/settings/${encodeURIComponent(key)}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: settingsKeys.all })
    },
  })
}

// ---------------------------------------------------------------- 健康

export function useHealth(options: { enabled?: MaybeRefOrGetter<boolean> } = {}) {
  return useQuery({
    queryKey: settingsKeys.health,
    queryFn: ({ signal }) => get<HealthResponse>('/health', { signal }),
    enabled: computed(() => toValue(options.enabled ?? true)),
    refetchInterval: 15000,
    retry: false,
    staleTime: 5000,
    meta: { suppressError: true },
  })
}

// ---------------------------------------------------------------- 维护

/** GET /maintenance/stats 的实际字段（types/api 的公共类型之后再补；这里本地扩展保证新字段可用）。 */
export type MaintenanceStatsDetail = MaintenanceStats & {
  /** 镜像诊断日志（data/diag）。 */
  diag_size: number
  /** autotest.log 轮转文件总大小。 */
  log_size: number
  /** 数据目录未归类杂项。 */
  other_size: number
}

export function useMaintenanceStats(options: { enabled?: MaybeRefOrGetter<boolean> } = {}) {
  return useQuery({
    queryKey: settingsKeys.maintenance,
    queryFn: ({ signal }) => get<MaintenanceStatsDetail>('/maintenance/stats', { signal }),
    enabled: computed(() => toValue(options.enabled ?? true)),
    retry: false,
    staleTime: 5000,
  })
}

export function useCleanup() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (payload: CleanupPayload) => post<CleanupResult>('/maintenance/cleanup', payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: settingsKeys.maintenance })
    },
  })
}

// ---------------------------------------------------------------- 无主文件 / 数据库整理
export interface OrphanFileItem {
  name: string
  path: string
  size: number
}

export interface OrphanCleanupResult {
  dry_run: boolean
  report_files: number
  report_bytes: number
  report_rows: number
  artifact_files: number
  artifact_bytes: number
  artifact_rows: number
  freed_bytes: number
  items: { reports: OrphanFileItem[]; artifacts: OrphanFileItem[] }
}

/** 清理 DB 已无引用的报告/产物文件（dry_run 只统计）。 */
export function useOrphanCleanup() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (dryRun: boolean) =>
      post<OrphanCleanupResult>('/maintenance/orphans', { dry_run: dryRun }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: settingsKeys.maintenance })
    },
  })
}

export interface VacuumResult {
  before_bytes: number
  after_bytes: number
  freed_bytes: number
}

/** checkpoint WAL + VACUUM（会短暂锁库）。 */
export function useVacuumDatabase() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => post<VacuumResult>('/maintenance/vacuum'),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: settingsKeys.maintenance })
    },
  })
}

// ---------------------------------------------------------------- 危险操作：清空运行记录
// 复用运行域现有接口（GET /runs + POST /runs/bulk-delete），设置页只做批量编排，
// 不新增后端端点；删除成功后同时刷新运行列表与维护统计。

export interface RunIdPage {
  items?: Array<{ id: number; status: string }>
}

export interface BulkDeleteRunsResult {
  deleted: number
  failed?: Array<{ id: number; code?: string; message?: string }>
}

/** 分页取运行 id/status，供「清除全部运行记录」筛选终态运行。 */
export async function fetchRunIds(params: { limit: number; offset: number }): Promise<RunIdPage> {
  return get<RunIdPage>('/runs', { query: params })
}

export function useBulkDeleteRunsForMaintenance() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (ids: number[]) => post<BulkDeleteRunsResult>('/runs/bulk-delete', { ids }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: runKeys.all })
      void queryClient.invalidateQueries({ queryKey: settingsKeys.maintenance })
    },
  })
}

// ---------------------------------------------------------------- 多选一键清理
// POST /maintenance/cleanup-selected：items 多选，逐项执行/估算，单项失败不影响其他项。

export type CleanupItemId =
  | 'expired_runs'
  | 'orphan_files'
  | 'vacuum'
  | 'diag_logs'
  | 'runtime_log'
  | 'script_trash'

export interface CleanupSelectedPayload {
  items: CleanupItemId[]
  retention_days?: number
  dry_run?: boolean
}

export interface CleanupSelectedItemResult {
  item: CleanupItemId
  ok: boolean
  freed_bytes: number
  /** 各科目明细字段不同（runs_deleted / files / before_bytes…），由 lib 负责文案化。 */
  detail: Record<string, unknown>
}

export interface CleanupSelectedFailure {
  item: string
  code: string
  message: string
}

export interface CleanupSelectedResult {
  dry_run: boolean
  retention_days: number
  items: CleanupSelectedItemResult[]
  failed: CleanupSelectedFailure[]
  freed_bytes: number
  /** dry_run 时等于逐项估算和；真清理时为 0。 */
  estimated_bytes: number
}

/** 多选一键清理：dry_run 只估算；成功后失效维护统计与健康缓存。 */
export function useCleanupSelected() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (payload: CleanupSelectedPayload) =>
      post<CleanupSelectedResult>('/maintenance/cleanup-selected', payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: settingsKeys.maintenance })
      void queryClient.invalidateQueries({ queryKey: settingsKeys.health })
    },
  })
}
