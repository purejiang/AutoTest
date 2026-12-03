import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import { createStep } from './nodeDefaults'
import NodeList from './NodeList.vue'

const passthrough = { template: '<div><slot /></div>' }
const buttonStub = {
  name: 'ElButton',
  props: { disabled: { type: Boolean, default: false } },
  emits: ['click'],
  template:
    '<button class="fake-button" :disabled="disabled" @click="$emit(\'click\', $event)"><slot /></button>',
}

function mountList(steps = [createStep('click', []), createStep('wait', ['s1'])]) {
  return mount(NodeList, {
    props: { steps, selectedId: null },
    global: {
      stubs: {
        'el-dropdown': passthrough,
        'el-dropdown-menu': passthrough,
        'el-dropdown-item': passthrough,
        'el-button': buttonStub,
        'el-input': true,
        'el-empty': true,
      },
    },
  })
}

describe('NodeList', () => {
  it('renders idx + inline type tag + title, and keeps the delete button', () => {
    const wrapper = mountList()
    const row = wrapper.find('.node-row')
    expect(row.find('.node-num').text()).toBe('1')
    expect(row.find('.node-main .node-type-tag').exists()).toBe(true)
    expect(row.find('.node-main .node-name').exists()).toBe(true)
    expect(row.find('.node-delete').exists()).toBe(true)
    expect(wrapper.find('.node-list-foot .add-node-btn').exists()).toBe(true)
  })

  it('toggles the step search row from the pane head', async () => {
    const wrapper = mountList()
    expect(wrapper.find('.node-search').exists()).toBe(false)
    await wrapper.find('.node-search-toggle').trigger('click')
    expect(wrapper.find('.node-search').exists()).toBe(true)
  })

  it('emits delete without selecting the row', async () => {
    const steps = [createStep('click', []), createStep('wait', ['s1'])]
    const wrapper = mountList(steps)
    const first = wrapper.findAll('.node-row')[0]
    await first.find('.node-delete').trigger('click')
    expect(wrapper.emitted('delete')?.[0]).toEqual([steps[0].id])
    expect(wrapper.emitted('select')).toBeUndefined()
  })

  it('disables delete when only one node remains', () => {
    const wrapper = mountList([createStep('click', [])])
    expect(wrapper.find('.node-delete').attributes('disabled')).toBeDefined()
  })
})
