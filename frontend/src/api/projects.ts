// 项目（脚本归属）API hooks（契约 §7.8）。项目注册表是 ~/.autotest/scripts/.projects.json。
import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query'
import type { Project } from '@/types/api'

import { del, get, post, put } from './client'

export interface CreateProjectPayload {
  name: string
  color?: string
  notes?: string
}

export interface UpdateProjectPayload {
  id: string
  name?: string
  /** 显式传空串 = 自动配色；不传 = 不改。 */
  color?: string
  notes?: string
}

export interface DeleteProjectResult {
  ok: boolean
  id: string
  moved: number
  failed: Array<{ id: string; code: string; message: string }>
}

export const projectKeys = {
  all: ['projects'] as const,
  list: () => [...projectKeys.all, 'list'] as const,
}

export function useProjects() {
  return useQuery({
    queryKey: projectKeys.list(),
    queryFn: async ({ signal }) => {
      const raw = await get<{ items?: Project[] } | Project[]>('/projects', { signal })
      const items = Array.isArray(raw) ? raw : (raw.items ?? [])
      return items
    },
    staleTime: 5000,
  })
}

export function useCreateProject() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (payload: CreateProjectPayload) => post<Project>('/projects', payload),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: projectKeys.all }),
  })
}

/** 改名 / 配色 / 备注：id 跟着 payload 走（管理弹窗一次管理多个项目）。 */
export function useUpdateProject() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...payload }: UpdateProjectPayload) =>
      put<Project>(`/projects/${encodeURIComponent(id)}`, payload),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: projectKeys.all }),
  })
}

/** 删除项目；非空项目必须带 moveTo（项目 id 或 UNASSIGNED_PROJECT），成员脚本随之迁移。 */
export function useDeleteProject() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, moveTo }: { id: string; moveTo?: string }) =>
      del<DeleteProjectResult>(
        `/projects/${encodeURIComponent(id)}`,
        undefined,
        { query: { move_to: moveTo } },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: projectKeys.all })
      // 成员脚本的归属变了，脚本列表 / facets 要跟着刷新。
      void queryClient.invalidateQueries({ queryKey: ['scripts'] })
    },
  })
}
