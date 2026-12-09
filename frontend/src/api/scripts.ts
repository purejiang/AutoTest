// 脚本 CRUD / 校验 / 导入导出 hooks（契约 §7.2）
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed, toValue, type MaybeRefOrGetter } from 'vue'

import type {
  BulkDeleteFailure,
  BulkDeleteResult,
  Script,
  ScriptData,
  ScriptFacets,
  ScriptRunResult,
  ScriptSort,
  ScriptSource,
  ScriptValidation,
} from '@/types/api'

import { del, downloadFile, get, itemsOf, post, put, totalOf, type ItemsLike } from './client'

export interface ScriptListParams {
  query?: string
  /** 只看某次录制生成的脚本（同一录制可多次生成多个脚本）。 */
  origin_recording_id?: string
  /** 服务端筛选（分页之前生效）：来源 / 最近一次运行结果桶 / 项目 / 启停。 */
  source?: ScriptSource
  result?: ScriptRunResult
  /** 项目 id；UNASSIGNED_PROJECT（'none'）= 未归类。 */
  project_id?: string
  /** 默认 all；选择器类调用方应传 'true' 把禁用脚本藏起来。 */
  enabled?: ScriptEnabledFilter
  sort?: ScriptSort
  limit?: number
  offset?: number
}

/** 列表 enabled 参数：all / true / false。 */
export type ScriptEnabledFilter = 'all' | 'true' | 'false'

/** 「未归类」在接口里的字面量（project_id 过滤 / 删除项目的 move_to）。 */
export const UNASSIGNED_PROJECT = 'none'

export interface CreateScriptPayload {
  name: string
  notes?: string
  data?: ScriptData | Record<string, unknown>
  /** 新建时归入的项目；不传 / null = 未归类。 */
  project_id?: string | null
}

export interface UpdateScriptPayload {
  name?: string
  notes?: string
  data?: ScriptData
  /** 归属 / 启停：不传 = 不改；显式 null = 未归类。只传这些字段时不改 updated_at。 */
  project_id?: string | null
  enabled?: boolean
  disabled_reason?: string
}

export interface BulkUpdateScriptsPayload {
  ids: string[]
  /** 不传 = 不改；null = 移到未归类。 */
  project_id?: string | null
  enabled?: boolean
  disabled_reason?: string
}

export interface BulkUpdateScriptsResult {
  updated: number
  failed: BulkDeleteFailure<string>[]
}

export interface DuplicateScriptPayload {
  name?: string
}

export interface ImportScriptPayload {
  data: unknown
}

export interface ScriptListResult {
  items: Script[]
  total: number
}

// ---------------------------------------------------------------- 回收站（v0.3 软删除）
/** 回收站条目：脚本字段 + 删除时间 + 预计永久删除时间。 */
export interface ScriptTrashItem extends Script {
  deleted_at: string | null
  purge_at: string | null
}

export interface ScriptTrashListParams {
  limit?: number
  offset?: number
}

export interface ScriptTrashListResult {
  items: ScriptTrashItem[]
  total: number
  retention_days: number
}

/** DELETE /scripts/{id}（软删除）返回。 */
export interface ScriptDeleteResult {
  ok: boolean
  id: string
  deleted_at: string
  purge_at: string | null
}

/** DELETE /scripts/{id}/purge（永久删除）返回。 */
export interface ScriptPurgeResult {
  ok: boolean
  id: string
}

/** POST /scripts/trash/empty（清空回收站）返回；failed 为仍被引用的条目。 */
export interface ScriptTrashEmptyResult {
  purged: number
  failed: BulkDeleteFailure<string>[]
}

/** 回收站保留天数兜底（后端返回 retention_days，缺失时按契约 30 天展示）。 */
export const SCRIPT_TRASH_RETENTION_DAYS = 30

export const scriptKeys = {
  all: ['scripts'] as const,
  lists: () => [...scriptKeys.all, 'list'] as const,
  list: (params: ScriptListParams) => [...scriptKeys.lists(), params] as const,
  detail: (id: string) => [...scriptKeys.all, 'detail', id] as const,
  trash: () => [...scriptKeys.all, 'trash'] as const,
  trashList: (params: ScriptTrashListParams) => [...scriptKeys.trash(), params] as const,
}

/**
 * 脚本写操作统一失效：列表 / 详情 / 回收站（trash 挂在 scriptKeys.all 下）。
 * 软删除后脚本从 active 列表消失、回收站出现，两处必须同时刷新。
 */
function invalidateScriptCaches(queryClient: ReturnType<typeof useQueryClient>): void {
  void queryClient.invalidateQueries({ queryKey: scriptKeys.all })
}

// ---------------------------------------------------------------- 查询

export function useScripts(
  params: MaybeRefOrGetter<ScriptListParams> = {},
  options: { enabled?: MaybeRefOrGetter<boolean> } = {},
) {
  const resolved = computed(() => toValue(params))
  return useQuery({
    queryKey: computed(() => scriptKeys.list(resolved.value)),
    queryFn: async ({ signal }) => {
      const raw = await get<ItemsLike<Script>>('/scripts', {
        signal,
        query: {
          query: resolved.value.query,
          origin_recording_id: resolved.value.origin_recording_id,
          source: resolved.value.source,
          result: resolved.value.result,
          project_id: resolved.value.project_id,
          enabled: resolved.value.enabled,
          sort: resolved.value.sort,
          limit: resolved.value.limit,
          offset: resolved.value.offset,
        },
      })
      return { items: itemsOf(raw), total: totalOf(raw) }
    },
    // 翻页时保留上一页 data/total，避免 total 瞬时为 0 让 el-pagination 把页码夹回 1。
    placeholderData: keepPreviousData,
    enabled: computed(() => toValue(options.enabled ?? true)),
    staleTime: 5000,
  })
}

/** facets 的入参：与列表相同的筛选维度（不含分页/排序，它们不影响计数）。 */
export type ScriptFacetsParams = Pick<
  ScriptListParams,
  'query' | 'origin_recording_id' | 'source' | 'result' | 'project_id' | 'enabled'
>

export function useScriptFacets(
  params: MaybeRefOrGetter<ScriptFacetsParams> = {},
  options: { enabled?: MaybeRefOrGetter<boolean> } = {},
) {
  const resolved = computed(() => toValue(params))
  return useQuery({
    queryKey: computed(() => [...scriptKeys.lists(), 'facets', resolved.value] as const),
    queryFn: ({ signal }) =>
      get<ScriptFacets>('/scripts/facets', {
        signal,
        query: {
          query: resolved.value.query,
          origin_recording_id: resolved.value.origin_recording_id,
          source: resolved.value.source,
          result: resolved.value.result,
          project_id: resolved.value.project_id,
          enabled: resolved.value.enabled,
        },
      }),
    enabled: computed(() => toValue(options.enabled ?? true)),
    staleTime: 5000,
  })
}

export function useScript(id: MaybeRefOrGetter<string | undefined>, options: { enabled?: boolean } = {}) {
  const resolved = computed(() => toValue(id))
  return useQuery({
    queryKey: computed(() => scriptKeys.detail(resolved.value ?? '')),
    queryFn: ({ signal }) => get<Script>(`/scripts/${encodeURIComponent(resolved.value as string)}`, { signal }),
    enabled: computed(() => Boolean(resolved.value) && (options.enabled ?? true)),
    staleTime: 10000,
  })
}

export function useScriptTrash(
  params: MaybeRefOrGetter<ScriptTrashListParams> = {},
  options: { enabled?: MaybeRefOrGetter<boolean> } = {},
) {
  const resolved = computed(() => toValue(params))
  return useQuery({
    queryKey: computed(() => scriptKeys.trashList(resolved.value)),
    queryFn: async ({ signal }) => {
      const raw = await get<ScriptTrashListResult>('/scripts/trash', {
        signal,
        query: { limit: resolved.value.limit, offset: resolved.value.offset },
      })
      return {
        items: itemsOf<ScriptTrashItem>(raw),
        total: totalOf<ScriptTrashItem>(raw),
        retention_days:
          typeof raw.retention_days === 'number' && raw.retention_days > 0
            ? raw.retention_days
            : SCRIPT_TRASH_RETENTION_DAYS,
      }
    },
    placeholderData: keepPreviousData,
    enabled: computed(() => toValue(options.enabled ?? true)),
    staleTime: 3000,
  })
}

// ---------------------------------------------------------------- 变更

export function useCreateScript() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (payload: CreateScriptPayload) => post<Script>('/scripts', payload),
    onSuccess: () => invalidateScriptCaches(queryClient),
  })
}

export function useUpdateScript(id: MaybeRefOrGetter<string | undefined>) {
  const queryClient = useQueryClient()
  const resolved = computed(() => toValue(id))
  return useMutation({
    mutationFn: (payload: UpdateScriptPayload) =>
      put<Script>(`/scripts/${encodeURIComponent(resolved.value as string)}`, payload),
    onSuccess: (script) => {
      if (resolved.value) queryClient.setQueryData(scriptKeys.detail(resolved.value), script)
      invalidateScriptCaches(queryClient)
    },
  })
}

export function useRestoreScriptFromRun() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (runId: number) => post<Script>('/scripts/restore-from-run', { run_id: runId }),
    onSuccess: (script) => {
      queryClient.setQueryData(scriptKeys.detail(script.id), script)
      invalidateScriptCaches(queryClient)
    },
  })
}

export function useDeleteScript() {
  const queryClient = useQueryClient()
  return useMutation({
    // 软删除：脚本移入回收站（30 天内可恢复），返回 deleted_at/purge_at。
    mutationFn: (id: string) => del<ScriptDeleteResult>(`/scripts/${encodeURIComponent(id)}`),
    onSuccess: () => invalidateScriptCaches(queryClient),
  })
}

export function useBulkDeleteScripts() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (ids: string[]) => post<BulkDeleteResult<string>>('/scripts/bulk-delete', { ids }),
    onSuccess: () => invalidateScriptCaches(queryClient),
  })
}

/** 批量改归属 / 启停；单条失败不影响其他（failed 汇总返回）。 */
export function useBulkUpdateScripts() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (payload: BulkUpdateScriptsPayload) =>
      post<BulkUpdateScriptsResult>('/scripts/bulk-update', payload),
    onSuccess: () => invalidateScriptCaches(queryClient),
  })
}

export function useDuplicateScript() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, name }: { id: string; name?: string }) =>
      post<Script>(`/scripts/${encodeURIComponent(id)}/duplicate`, name ? { name } : {}),
    onSuccess: () => invalidateScriptCaches(queryClient),
  })
}

export function useValidateScriptData() {
  return useMutation({
    mutationFn: (payload: { data: unknown }) => post<ScriptValidation>('/scripts/validate', payload),
  })
}

export function useImportScript() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (payload: ImportScriptPayload) => post<Script>('/scripts/import', payload),
    onSuccess: () => invalidateScriptCaches(queryClient),
  })
}

/** 从回收站恢复（保留原 id）；恢复后 active 列表与回收站同时失效。 */
export function useRestoreScript() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      post<Script>(`/scripts/${encodeURIComponent(id)}/restore`),
    onSuccess: (script) => {
      queryClient.setQueryData(scriptKeys.detail(script.id), script)
      invalidateScriptCaches(queryClient)
    },
  })
}

/** 永久删除回收站里的脚本；被 active / 回收站内其他脚本引用 → 409（failed 走全局错误提示）。 */
export function usePurgeScript() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      del<ScriptPurgeResult>(`/scripts/${encodeURIComponent(id)}/purge`),
    onSuccess: () => invalidateScriptCaches(queryClient),
  })
}

/** 清空回收站：被 active 脚本引用的条目跳过，返回 purged/failed 汇总。 */
export function useEmptyScriptTrash() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => post<ScriptTrashEmptyResult>('/scripts/trash/empty'),
    onSuccess: () => invalidateScriptCaches(queryClient),
  })
}

/** 导出 json 附件（浏览器原生下载，经 vite proxy/后端静态）。 */
export function exportScript(id: string, name?: string): void {
  downloadFile(`/scripts/${encodeURIComponent(id)}/export`, name ? `${name}.json` : undefined)
}
