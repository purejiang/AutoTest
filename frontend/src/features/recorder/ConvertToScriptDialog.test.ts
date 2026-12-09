import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { describe, expect, it, vi } from 'vitest'

import type { RecordingEvent } from '@/types/api'

import ConvertToScriptDialog from './ConvertToScriptDialog.vue'

vi.mock('@/api/projects', async () => {
  const { ref } = await import('vue')
  return { useProjects: () => ({ data: ref([]) }) }
})

const events = [1, 2, 3, 9, 10].map((seq) => ({ seq }) as unknown as RecordingEvent)
const selected = [2, 9].map((seq) => ({ seq }) as unknown as RecordingEvent)

const dialogStub = {
  props: ['modelValue', 'title'],
  emits: ['update:modelValue'],
  template: '<div class="dialog"><slot /><slot name="footer" /></div>',
}
const formStub = { template: '<div><slot /></div>' }
const inputStub = {
  props: ['modelValue', 'placeholder', 'maxlength'],
  emits: ['update:modelValue', 'input'],
  template: '<input :value="modelValue" />',
}
const radioGroupStub = {
  name: 'RadioGroupStub',
  props: ['modelValue'],
  emits: ['update:modelValue'],
  template: '<div class="radio-group"><slot /></div>',
}
const radioButtonStub = {
  props: ['value', 'disabled'],
  template: '<button class="radio-button" :disabled="disabled"><slot /></button>',
}
const numberStub = {
  name: 'NumberStub',
  props: ['modelValue', 'min', 'max'],
  emits: ['update:modelValue'],
  template: '<input class="number" :value="modelValue" />',
}
const buttonStub = {
  props: ['disabled', 'loading', 'type', 'text', 'size'],
  emits: ['click'],
  template: '<button :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
}
const noticeStub = {
  props: ['title'],
  template: '<div class="notice"><slot /></div>',
}
const switchStub = {
  props: ['modelValue'],
  emits: ['update:modelValue'],
  template: '<button class="switch-stub"></button>',
}
const customEditorStub = { template: '<div class="custom-editor-stub"><slot /></div>' }

function mountDialog(props: Record<string, unknown> = {}) {
  return mount(ConvertToScriptDialog, {
    props: {
      open: true,
      recordingName: '录制 1',
      eventCount: 5,
      events,
      selectedEvents: [],
      ...props,
    },
    global: {
      stubs: {
        'el-dialog': dialogStub,
        'el-form': formStub,
        'el-form-item': formStub,
        'el-input': inputStub,
        'el-radio-group': radioGroupStub,
        'el-radio-button': radioButtonStub,
        'el-input-number': numberStub,
        'el-button': buttonStub,
        'el-switch': switchStub,
        Notice: noticeStub,
        CustomNodesEditor: customEditorStub,
      },
    },
  })
}

function primaryButton(wrapper: ReturnType<typeof mountDialog>) {
  return wrapper
    .findAll('button')
    .find((button) => button.text().includes('转换') || button.text().includes('再生成') || button.text().includes('重试'))
}

describe('ConvertToScriptDialog', () => {
  it('defaults to all nodes and submits without seq filters', async () => {
    const wrapper = mountDialog()
    expect(wrapper.findComponent(inputStub).props('modelValue')).toBe('录制 1 脚本')
    expect(wrapper.text()).toContain('共 5 个节点')
    await primaryButton(wrapper)!.trigger('click')
    expect(wrapper.emitted('submit')?.[0]?.[0]).toEqual({
      name: '录制 1 脚本',
      target_mode: 'element',
    })
  })

  it('submits selected node seqs', async () => {
    const wrapper = mountDialog({ selectedEvents: selected })
    await wrapper.findAllComponents(radioGroupStub)[0]!.vm.$emit('update:modelValue', 'selected')
    await nextTick()
    expect(wrapper.text()).toContain('已选中 2 个节点')
    await primaryButton(wrapper)!.trigger('click')
    expect(wrapper.emitted('submit')?.[0]?.[0]).toMatchObject({ include_seqs: [2, 9] })
  })

  it('submits an inclusive seq range and renames the script', async () => {
    const wrapper = mountDialog()
    await wrapper.findAllComponents(radioGroupStub)[0]!.vm.$emit('update:modelValue', 'range')
    await nextTick()
    const numbers = wrapper.findAllComponents(numberStub)
    await numbers[0]!.vm.$emit('update:modelValue', 3)
    await nextTick()
    await numbers[1]!.vm.$emit('update:modelValue', 8)
    await nextTick()
    expect(wrapper.findComponent(inputStub).props('modelValue')).toBe('录制 1 #3-8')
    expect(wrapper.text()).toContain('seq 3–8 · 1 个节点')
    await primaryButton(wrapper)!.trigger('click')
    expect(wrapper.emitted('submit')?.[0]?.[0]).toMatchObject({ seq_from: 3, seq_to: 8 })
  })

  it('keeps a manually edited name across scope changes', async () => {
    const wrapper = mountDialog()
    await wrapper.findComponent(inputStub).vm.$emit('update:modelValue', '我的脚本')
    await wrapper.findComponent(inputStub).vm.$emit('input')
    await nextTick()
    await wrapper.findAllComponents(radioGroupStub)[0]!.vm.$emit('update:modelValue', 'range')
    await nextTick()
    expect(wrapper.findComponent(inputStub).props('modelValue')).toBe('我的脚本')
  })

  it('disables submit when the scope has no nodes or the range is inverted', async () => {
    const wrapper = mountDialog({ selectedEvents: [] })
    await wrapper.findAllComponents(radioGroupStub)[0]!.vm.$emit('update:modelValue', 'selected')
    await nextTick()
    expect(primaryButton(wrapper)!.attributes('disabled')).toBeDefined()

    await wrapper.findAllComponents(radioGroupStub)[0]!.vm.$emit('update:modelValue', 'range')
    await nextTick()
    const numbers = wrapper.findAllComponents(numberStub)
    await numbers[0]!.vm.$emit('update:modelValue', 8)
    await nextTick()
    await numbers[1]!.vm.$emit('update:modelValue', 3)
    await nextTick()
    expect(wrapper.text()).toContain('起始 seq 不能大于结束 seq')
    expect(primaryButton(wrapper)!.attributes('disabled')).toBeDefined()
  })

  it('renders mockup-style node preview and custom node rows', () => {
    const wrapper = mountDialog()
    expect(wrapper.text()).toContain('将转换为 5 个步骤')
    expect(wrapper.text()).toContain('生成节点')
    expect(wrapper.text()).toContain('生成后立即打开编辑器')
    expect(wrapper.text()).toContain('元素优先（跨设备推荐）')
    expect(wrapper.text()).toContain('坐标（按源分辨率换算）')
    expect(wrapper.findAll('.conv-node').length).toBeGreaterThan(0)
  })

  it('submits custom nodes and the open-editor choice as separate options', async () => {
    const customNodes = [
      { id: 'c1', type: 'assert', name: '检查会员标识', target: '会员', anchorSeq: null },
    ] as const
    const wrapper = mountDialog({ customNodes: [...customNodes] })
    await primaryButton(wrapper)!.trigger('click')
    const [payload, options] = wrapper.emitted('submit')?.[0] ?? []
    // to_script 请求体不变：自定义节点只在前端后处理。
    expect(payload).toEqual({ name: '录制 1 脚本', target_mode: 'element' })
    expect(options).toMatchObject({ openEditor: true })
    expect((options as { customNodes: unknown[] }).customNodes).toEqual([...customNodes])
  })

  it('disables submit when a custom node is invalid', () => {
    const wrapper = mountDialog({
      customNodes: [{ id: 'c1', type: 'assert', name: '检查会员标识', target: '', anchorSeq: null }],
    })
    expect(primaryButton(wrapper)!.attributes('disabled')).toBeDefined()
  })

  it('honours an explicit point default from settings', async () => {
    const wrapper = mountDialog({ defaultTargetMode: 'point' })
    await primaryButton(wrapper)!.trigger('click')
    expect(wrapper.emitted('submit')?.[0]?.[0]).toMatchObject({ target_mode: 'point' })
  })

  it('shows the recording source resolution in the coordinate hint', () => {
    const wrapper = mountDialog({ sourceResolution: '1080 × 2400' })
    expect(wrapper.text()).toContain('1080 × 2400')
    expect(wrapper.text()).not.toContain('该录制没有源分辨率')
  })

  it('uses the regenerate copy when the recording already has scripts', () => {
    const wrapper = mountDialog({ hasExistingScript: true })
    expect(wrapper.findComponent(dialogStub).props('title')).toBe('再生成一个脚本')
    expect(primaryButton(wrapper)!.text()).toContain('再生成')
  })
})
