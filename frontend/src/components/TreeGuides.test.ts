import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import TreeGuides from './TreeGuides.vue'

describe('TreeGuides', () => {
  it('aligns vertical guides to ancestor chevron centers and can hide the elbow', () => {
    const wrapper = mount(TreeGuides, {
      props: { depth: 2, indent: 18, startOffset: 15, elbow: false },
    })
    const guides = wrapper.findAll('.tree-v')
    expect(guides.map((guide) => guide.attributes('style'))).toEqual([
      'left: 15px;',
      'left: 33px;',
    ])
    expect(wrapper.find('.tree-elbow').exists()).toBe(false)
  })

  it('keeps the elbow for other tree views by default', () => {
    const wrapper = mount(TreeGuides, { props: { depth: 1 } })
    expect(wrapper.find('.tree-elbow').exists()).toBe(true)
    expect(wrapper.find('.tree-v').attributes('style')).toBe('left: 8px;')
  })
})
