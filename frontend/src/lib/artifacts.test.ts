import { describe, expect, it } from 'vitest'

import type { Artifact } from '@/types/api'

import { artifactDisplayName, artifactPreviewItems, groupArtifactsByStep, isImageArtifact } from './artifacts'

function artifact(partial: Partial<Artifact> & Pick<Artifact, 'id' | 'kind'>): Artifact {
  return {
    run_id: 1,
    step_result_id: null,
    name: '',
    path: '/tmp/x.png',
    url: null,
    size: 1,
    created_at: null,
    ...partial,
  } as Artifact
}

describe('artifact helpers', () => {
  it('名称保留中文/节点地址，空名称回退文件名', () => {
    expect(artifactDisplayName(artifact({ id: 1, kind: 'screenshot', name: '2-12_s6_区服信息' }))).toBe(
      '2-12_s6_区服信息',
    )
    expect(artifactDisplayName(artifact({ id: 2, kind: 'logcat', name: '', path: '/tmp/a.log' }))).toBe(
      'a.log',
    )
  })

  it('按 step_result_id 分组并过滤没有直链的预览图', () => {
    const items = [
      artifact({ id: 1, kind: 'screenshot', step_result_id: 10, url: '/artifacts/a.png' }),
      artifact({ id: 2, kind: 'logcat', step_result_id: 10, url: '/artifacts/a.log' }),
      artifact({ id: 3, kind: 'screenshot', step_result_id: null, url: '/artifacts/b.png' }),
    ]
    expect(groupArtifactsByStep(items).get(10)?.map((item) => item.id)).toEqual([1, 2])
    expect(artifactPreviewItems(items).map((item) => item.artifact.id)).toEqual([1, 3])
    expect(isImageArtifact(items[0])).toBe(true)
    expect(isImageArtifact(items[1])).toBe(false)
  })
})
