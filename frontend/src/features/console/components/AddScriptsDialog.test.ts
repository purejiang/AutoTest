import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

import AddScriptsDialog from './AddScriptsDialog.vue'

vi.mock('@/api/scripts', async () => {
  const { ref: vueRef } = await import('vue')
  const scripts = [
    { id: 'a', name: '脚本 A', step_count: 2, data: { variables: {}, steps: [] } },
    { id: 'b', name: '脚本 B', step_count: 3, data: { variables: {}, steps: [] } },
    { id: 'c', name: '脚本 C', step_count: 4, data: { variables: {}, steps: [] } },
  ]
  return {
    useScripts: () => ({
      data: vueRef({ items: scripts, total: scripts.length }),
      isPending: vueRef(false),
    }),
  }
})

const buttonStub = {
  props: ['disabled', 'loading', 'type', 'size', 'text'],
  emits: ['click'],
  template: '<button :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
}
const dialogStub = {
  props: ['modelValue', 'title', 'width'],
  emits: ['update:modelValue'],
  template: '<div class="dialog-stub"><slot /><slot name="footer" /></div>',
}

function mountDialog() {
  return mount(AddScriptsDialog, {
    props: { open: true, queuedIds: [] },
    global: {
      stubs: {
        'el-button': buttonStub,
        'el-dialog': dialogStub,
        'el-input': { template: '<input />' },
        'el-checkbox': { props: ['modelValue', 'disabled'], template: '<span class="cb" />' },
        SignalIcon: true,
      },
    },
  })
}

describe('AddScriptsDialog', () => {
  it('emits the picked scripts in check order (not list order)', async () => {
    const wrapper = mountDialog()
    await flushPromises()
    const rows = wrapper.findAll('.console-queue-pick')
    expect(rows).toHaveLength(3)

    // 先勾 C 再勾 A：入队顺序应为 C、A（列表顺序是 A、B、C）
    await rows[2]!.trigger('click')
    await rows[0]!.trigger('click')

    const confirm = wrapper.findAll('button').find((button) => button.text().includes('加入队列'))
    expect(confirm).toBeTruthy()
    await confirm!.trigger('click')

    const emitted = wrapper.emitted('add')
    expect(emitted).toHaveLength(1)
    expect((emitted![0]![0] as Array<{ id: string }>).map((script) => script.id)).toEqual(['c', 'a'])
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('select-all still adds in list order', async () => {
    const wrapper = mountDialog()
    await flushPromises()
    const selectAll = wrapper.findAll('button').find((button) => button.text().includes('全选'))
    await selectAll!.trigger('click')
    const confirm = wrapper.findAll('button').find((button) => button.text().includes('加入队列'))
    await confirm!.trigger('click')
    const emitted = wrapper.emitted('add')
    expect((emitted![0]![0] as Array<{ id: string }>).map((script) => script.id)).toEqual([
      'a',
      'b',
      'c',
    ])
  })

  it('does not add already-queued scripts (置灰)', async () => {
    const wrapper = mount(AddScriptsDialog, {
      props: { open: true, queuedIds: ['b'] },
      global: {
        stubs: {
          'el-button': buttonStub,
          'el-dialog': dialogStub,
          'el-input': { template: '<input />' },
          'el-checkbox': { props: ['modelValue', 'disabled'], template: '<span class="cb" />' },
          SignalIcon: true,
        },
      },
    })
    await flushPromises()
    const rows = wrapper.findAll('.console-queue-pick')
    await rows[1]!.trigger('click') // 已入队的 B，点击无效
    const confirm = wrapper.findAll('button').find((button) => button.text().includes('加入队列'))
    expect(confirm!.attributes('disabled')).toBeDefined()
  })
})
