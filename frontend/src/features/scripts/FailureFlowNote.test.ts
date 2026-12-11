import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import FailureFlowNote from './FailureFlowNote.vue'

describe('FailureFlowNote', () => {
  it('渲染单行失败流程摘要，并把全文放进 title', () => {
    const summary = '失败 → 重试 1 次（最多尝试 2 次，间隔 1000 ms） → 仍失败 → 中止整个运行 → 保存失败截图'
    const wrapper = mount(FailureFlowNote, { props: { summary } })

    expect(wrapper.find('.failure-flow').attributes('role')).toBe('note')
    expect(wrapper.find('.failure-flow').attributes('title')).toBe(summary)
    expect(wrapper.text()).toContain('失败 → 重试 1 次')
    expect(wrapper.find('.failure-flow-arrow').text()).toBe('↳')
  })
})
