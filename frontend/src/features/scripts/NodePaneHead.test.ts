import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { StepNode } from '@/types/api'

import NodePaneHead from './NodePaneHead.vue'
import { createStep } from './nodeDefaults'

const switchStub = {
  name: 'ElSwitch',
  props: { modelValue: { type: Boolean, default: false } },
  emits: ['update:modelValue'],
  template:
    '<button class="fake-switch" :data-on="String(modelValue)" @click="$emit(\'update:modelValue\', !modelValue)" />',
}

function mountHead(partial: Partial<StepNode> = {}, index = 0) {
  const node: StepNode = { ...createStep('wait', []), ...partial }
  return mount(NodePaneHead, {
    props: { index, node },
    global: { stubs: { 'el-switch': switchStub } },
  })
}

describe('NodePaneHead', () => {
  it('用 step N: 名称 作标题（1-based 序号），第二行显示可复制的节点 ID', () => {
    const wrapper = mountHead({ name: '等待首页加载' }, 1)

    expect(wrapper.find('.node-step').text()).toBe('step 2:')
    expect(wrapper.find('.node-name').text()).toBe('等待首页加载')
    expect(wrapper.find('.node-id code').text()).toBe('s1')
    expect(wrapper.find('.node-type-tag').text()).toBe('wait')
    expect(wrapper.find('.node-id').attributes('title')).toContain('复制节点 ID')
  })

  it('节点名为空时回退到类型名', () => {
    const wrapper = mountHead({ name: '   ' })
    expect(wrapper.find('.node-name').text()).toBe('等待')
  })

  it('禁用节点显示「已禁用」，开关下发 update:enabled', async () => {
    const wrapper = mountHead({ enabled: false })
    expect(wrapper.find('.node-off-tag').text()).toBe('已禁用')

    await wrapper.find('.fake-switch').trigger('click')
    expect(wrapper.emitted('update:enabled')?.[0]).toEqual([true])
  })

  it('有执行条件时显示条件标记，并带摘要 title', () => {
    const wrapper = mountHead({
      when: {
        mode: 'require',
        timeout_ms: 3000,
        poll_interval_ms: 350,
        condition: { type: 'target', target: { by: 'text', value: '首页', index: 0 }, state: 'visible' },
      },
    })
    expect(wrapper.find('.node-cond-tag').text()).toBe('条件')
    expect(wrapper.find('.node-cond-tag').attributes('title')).toContain('可见')
  })
})
