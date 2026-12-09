import { beforeEach, describe, expect, it } from 'vitest'

import type { Project, Script, ScriptFacets } from '@/types/api'

import {
  effectiveProjectId,
  facetProjectCounts,
  groupByProject,
  projectTone,
  PROJECT_TONES,
  readLastProject,
  UNASSIGNED_PROJECT,
  writeLastProject,
} from './projects'

function makeProject(id: string, name: string, color = ''): Project {
  return { id, name, color, notes: '', created_at: null, updated_at: null }
}

function makeScript(id: string, projectId: string | null = null, enabled = true): Script {
  return {
    id,
    name: id,
    notes: '',
    source: 'manual',
    project_id: projectId,
    enabled,
    schema_version: 1,
    data: {
      schema_version: 1,
      name: id,
      notes: '',
      variables: {},
      settings: {} as never,
      defaults: { retry: null },
      steps: [],
    },
    created_at: null,
    updated_at: null,
  }
}

describe('projectTone', () => {
  it('显式颜色优先，且必须是色板内的值', () => {
    expect(projectTone(makeProject('p_a', 'A', 'violet'))).toBe('violet')
    expect(projectTone(makeProject('p_a', 'A', 'red'))).not.toBe('red')
    expect(projectTone(null)).toBe('gray')
  })

  it('没有颜色时按 id 稳定散列到色板（同 id 同色，不同 id 尽量不同）', () => {
    const a = projectTone(makeProject('p_111111111111', 'A'))
    expect(projectTone(makeProject('p_111111111111', '改名了'))).toBe(a)
    expect(PROJECT_TONES).toContain(a)
    const tones = new Set(['p_1', 'p_2', 'p_3', 'p_4', 'p_5', 'p_6'].map((id) => projectTone(makeProject(id, id))))
    expect(tones.size).toBeGreaterThan(1)
  })
})

describe('effectiveProjectId / groupByProject', () => {
  const k5 = makeProject('p_k5', 'K5', 'cyan')
  const lyj = makeProject('p_lyj', 'lyj')

  it('指向已不存在项目的脚本按未归类处理', () => {
    const known = new Set([k5.id, lyj.id])
    expect(effectiveProjectId(makeScript('a', k5.id), known)).toBe(k5.id)
    expect(effectiveProjectId(makeScript('b', 'p_gone'), known)).toBeNull()
    expect(effectiveProjectId(makeScript('c', null), known)).toBeNull()
  })

  it('按注册表顺序分组、组内保持传入顺序，未归类最后且只在非空时出现', () => {
    const groups = groupByProject(
      [makeScript('s1', k5.id), makeScript('s2', null), makeScript('s3', k5.id), makeScript('s4', 'p_gone'), makeScript('s5', lyj.id)],
      [k5, lyj],
    )
    expect(groups.map((group) => [group.projectId, group.name, group.tone])).toEqual([
      [k5.id, 'K5', 'cyan'],
      [lyj.id, 'lyj', projectTone(lyj)],
      [null, '未归类', 'gray'],
    ])
    expect(groups[0]!.scripts.map((script) => script.id)).toEqual(['s1', 's3'])
    expect(groups[2]!.scripts.map((script) => script.id)).toEqual(['s2', 's4'])
  })

  it('空项目不出现；没有未归类脚本时没有未归类组', () => {
    const groups = groupByProject([makeScript('s1', lyj.id)], [k5, lyj])
    expect(groups.map((group) => group.projectId)).toEqual([lyj.id])
  })
})

describe('facetProjectCounts', () => {
  it('读取各项目与未归类的计数，缺失时为空 Map', () => {
    const facets = {
      total: 3,
      results: { success: 0, partial: 0, failed: 0, draft: 3 },
      sources: {},
      projects: [
        { project_id: 'p_k5', name: 'K5', count: 2 },
        { project_id: null, name: '未归类', count: 1 },
      ],
    } satisfies ScriptFacets
    const counts = facetProjectCounts(facets)
    expect(counts.get('p_k5')).toBe(2)
    expect(counts.get(null)).toBe(1)
    expect(counts.get('p_none')).toBeUndefined()
    expect(facetProjectCounts(undefined).size).toBe(0)
  })
})

describe('lastProject 记忆', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('记住 / 清除上次选择的项目；未归类不记忆', () => {
    expect(readLastProject()).toBeNull()
    writeLastProject('p_k5')
    expect(readLastProject()).toBe('p_k5')
    writeLastProject(UNASSIGNED_PROJECT)
    expect(readLastProject()).toBeNull()
    writeLastProject(null)
    expect(readLastProject()).toBeNull()
  })
})
