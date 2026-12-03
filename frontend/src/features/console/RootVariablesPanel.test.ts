import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const holder = vi.hoisted(() => ({
  data: null as unknown as { value: { variables: Record<string, string>; path: string } },
  mutateAsync: null as unknown as ReturnType<typeof vi.fn>,
}))

vi.mock('@/api/variables', async () => {
  const { ref } = await import('vue')
  holder.data = ref({ variables: {}, path: '/tmp/autotest/variables.json' }) as never
  holder.mutateAsync = vi.fn(async (variables: Record<string, string>) => {
    holder.data.value = { variables, path: '/tmp/autotest/variables.json' }
    return holder.data.value
  }) as never
  return {
    useRootVariables: () => ({
      data: holder.data,
      isLoading: ref(false),
      isError: ref(false),
      error: ref(null),
      refetch: vi.fn(),
    }),
    useUpdateRootVariables: () => ({
      mutateAsync: holder.mutateAsync,
      isPending: ref(false),
      isError: ref(false),
      error: ref(null),
    }),
  }
})

import RootVariablesPanel from './RootVariablesPanel.vue'

const inputStub = {
  props: ['modelValue'],
  emits: ['update:modelValue'],
  template:
    '<input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
}

const variableFieldStub = {
  props: ['modelValue'],
  emits: ['update:modelValue'],
  template:
    '<input class="vf" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
}

const buttonStub = {
  props: ['disabled', 'loading', 'text', 'type', 'size', 'plain'],
  emits: ['click'],
  template: '<button :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
}

const noticeStub = {
  props: ['title'],
  template: '<div><div class="notice-title">{{ title }}</div><slot /><slot name="actions" /></div>',
}

function mountPanel() {
  return mount(RootVariablesPanel, {
    global: {
      stubs: {
        'el-input': inputStub,
        'el-button': buttonStub,
        Notice: noticeStub,
        VariableField: variableFieldStub,
      },
    },
  })
}

function button(wrapper: ReturnType<typeof mountPanel>, text: string) {
  return wrapper.findAll('button').find((item) => item.text().includes(text))
}

beforeEach(() => {
  window.localStorage.clear()
  holder.data.value = { variables: {}, path: '/tmp/autotest/variables.json' }
  holder.mutateAsync.mockClear()
})

describe('RootVariablesPanel 根变量表单', () => {
  it('读取并展示根变量与文件路径', async () => {
    holder.data.value = {
      variables: { 'root.account': 'alice' },
      path: '/tmp/autotest/variables.json',
    }
    const wrapper = mountPanel()
    await flushPromises()

    const inputs = wrapper.findAll('input')
    expect((inputs[0]?.element as HTMLInputElement).value).toBe('root.account')
    expect((wrapper.find('.vf').element as HTMLInputElement).value).toBe('alice')
    expect(wrapper.text()).toContain('/tmp/autotest/variables.json')
    expect(button(wrapper, '保存')?.attributes('disabled')).toBeDefined()
  })

  it('添加行、修改值后保存为对象', async () => {
    const wrapper = mountPanel()
    await flushPromises()

    await button(wrapper, '添加')?.trigger('click')
    const inputs = wrapper.findAll('input')
    expect((inputs[0]?.element as HTMLInputElement).value).toBe('root_1')
    await inputs[0].setValue('root.name')
    await wrapper.find('.vf').setValue('alice')

    await button(wrapper, '保存')?.trigger('click')
    await flushPromises()
    expect(holder.mutateAsync).toHaveBeenCalledWith({ 'root.name': 'alice' })
  })

  it('非法变量名会提示并禁用保存', async () => {
    holder.data.value = {
      variables: { 'bad name': 'x' },
      path: '/tmp/autotest/variables.json',
    }
    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.text()).toContain('变量名不合法')
    expect(button(wrapper, '保存')?.attributes('disabled')).toBeDefined()
  })

  it('服务端为空时提供旧 localStorage 导入', async () => {
    window.localStorage.setItem('autotest.globalVars.v1', '{"base":"alice"}')
    const wrapper = mountPanel()
    await flushPromises()

    expect(wrapper.text()).toContain('检测到旧版浏览器全局变量')
    await button(wrapper, '导入')?.trigger('click')
    await flushPromises()

    expect(holder.mutateAsync).toHaveBeenCalledWith({ base: 'alice' })
    expect(window.localStorage.getItem('autotest.globalVars.v1')).toBeNull()
  })
})
