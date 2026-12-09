import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, ref, toValue, type MaybeRefOrGetter } from 'vue'

import type { ScriptListParams } from '@/api/scripts'

import AddScriptsDialog from './AddScriptsDialog.vue'

vi.mock('@/api/projects', async () => {
  const { ref } = await import('vue')
  return { useProjects: () => ({ data: ref([]) }) }
})

function threeScripts() {
  return [
    { id: 'a', name: '脚本 A', step_count: 2, data: { variables: {}, steps: [] } },
    { id: 'b', name: '脚本 B', step_count: 3, data: { variables: {}, steps: [] } },
    { id: 'c', name: '脚本 C', step_count: 4, data: { variables: {}, steps: [] } },
  ]
}

function manyScripts(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `s${index}`,
    name: `脚本 ${index}`,
    step_count: 2,
    data: { variables: {}, steps: [] },
  }))
}

// 当前用例的数据集；模拟服务端分页：只按 limit 截取，total 永远是全部条数。
let dataset = threeScripts()

vi.mock('@/api/scripts', async () => {
  const { computed: vueComputed, ref: vueRef, toValue: vueToValue } = await import('vue')
  return {
    useScripts: (params: MaybeRefOrGetter<ScriptListParams>) => {
      const resolved = vueComputed(() => vueToValue(params))
      return {
        data: vueComputed(() => ({
          items: dataset.slice(0, resolved.value.limit ?? 50),
          total: dataset.length,
        })),
        isPending: vueRef(false),
      }
    },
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
  beforeEach(() => {
    dataset = threeScripts()
  })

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

  it('超过一页时显示「加载更多」，点一下把剩下的全部翻出来', async () => {
    dataset = manyScripts(60)
    const wrapper = mountDialog()
    await flushPromises()
    expect(wrapper.findAll('.console-queue-pick')).toHaveLength(50)
    const more = wrapper.findAll('button').find((button) => button.text().includes('加载更多'))
    expect(more?.text()).toContain('还有 10 个')

    await more!.trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.console-queue-pick')).toHaveLength(60)
    expect(wrapper.findAll('button').some((button) => button.text().includes('加载更多'))).toBe(false)
  })

  it('超过单次请求上限（500）时提示用搜索缩小范围，不再提供加载更多', async () => {
    dataset = manyScripts(520)
    const wrapper = mountDialog()
    await flushPromises()
    expect(wrapper.findAll('.console-queue-pick')).toHaveLength(50)

    // 每点一次多 50 条，直到 500（后端单次上限）；之后只剩提示，没有按钮。
    const moreButton = () =>
      wrapper.findAll('button').find((button) => button.text().includes('加载更多'))
    for (let clicks = 0; clicks < 20 && moreButton(); clicks += 1) {
      await moreButton()!.trigger('click')
      await flushPromises()
    }
    expect(wrapper.findAll('.console-queue-pick')).toHaveLength(500)
    expect(wrapper.text()).toContain('仅显示前 500 个，请用搜索缩小范围')
    expect(moreButton()).toBeUndefined()
  })
})
