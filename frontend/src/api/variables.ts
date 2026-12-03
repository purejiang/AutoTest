// 根变量（变量树最顶层）读写 hooks：GET/PUT /api/variables（契约 §3/§7.7）。
import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed, toValue, type MaybeRefOrGetter } from 'vue'

import type { RootVariablesResponse } from '@/types/api'

import { get, put } from './client'

export const variablesKeys = {
  all: ['variables'] as const,
  root: () => [...variablesKeys.all, 'root'] as const,
}

export function useRootVariables(
  options: { enabled?: MaybeRefOrGetter<boolean> } = {},
) {
  return useQuery({
    queryKey: variablesKeys.root(),
    queryFn: ({ signal }) => get<RootVariablesResponse>('/variables', { signal }),
    enabled: computed(() => toValue(options.enabled ?? true)),
    staleTime: 5000,
  })
}

export function useUpdateRootVariables() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (variables: Record<string, string>) =>
      put<RootVariablesResponse>('/variables', { variables }),
    onSuccess: (data) => {
      queryClient.setQueryData(variablesKeys.root(), data)
      void queryClient.invalidateQueries({ queryKey: variablesKeys.all })
    },
  })
}
