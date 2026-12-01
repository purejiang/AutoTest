import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { nextTick } from 'vue'

import type { Artifact } from '@/types/api'

import RunArtifactsCard from './RunArtifactsCard.vue'

function artifact(partial: Partial<Artifact> & Pick<Artifact, 'id' | 'kind'>): Artifact {
  return {
    run_id: 1,
    step_result_id: null,
    name: `${partial.kind}-${partial.id}.png`,
    path: `/tmp/${partial.kind}-${partial.id}.png`,
    url: `/artifacts/${partial.kind}-${partial.id}.png`,
    size: 10,
    created_at: null,
    ...partial,
  } as Artifact
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('RunArtifactsCard', () => {
  it('screenshots open in an in-page masked viewer with zoom/close instead of a new tab', async () => {
    const wrapper = mount(RunArtifactsCard, {
      props: { artifacts: [artifact({ id: 1, kind: 'screenshot' }), artifact({ id: 2, kind: 'logcat' })] },
      global: { stubs: { 'el-empty': true } },
    })

    // 截图不再渲染成新标签页链接；日志仍可下载。
    expect(wrapper.find('.artifact-thumb-button').exists()).toBe(true)
    expect(wrapper.find('.artifact-thumb-button').element.tagName).toBe('BUTTON')
    expect(wrapper.find('a[target="_blank"] img').exists()).toBe(false)

    await wrapper.find('.artifact-thumb-button').trigger('click')
    await nextTick()

    expect(document.body.querySelector('.el-image-viewer__wrapper')).not.toBeNull()
    expect(document.body.querySelector('.el-image-viewer__mask')).not.toBeNull()
    expect(document.body.querySelector('.el-image-viewer__close')).not.toBeNull()
    expect(document.body.querySelector('.el-image-viewer__actions')).not.toBeNull()

    ;(document.body.querySelector('.el-image-viewer__close') as HTMLElement).click()
    await nextTick()
    expect(document.body.querySelector('.el-image-viewer__wrapper')).toBeNull()
  })

  it('screenshots without a direct url stay non-clickable', () => {
    const wrapper = mount(RunArtifactsCard, {
      props: { artifacts: [artifact({ id: 3, kind: 'screenshot', url: null })] },
      global: { stubs: { 'el-empty': true } },
    })
    expect(wrapper.find('.artifact-thumb-button').exists()).toBe(false)
    expect(wrapper.text()).toContain('无直链')
  })
})
