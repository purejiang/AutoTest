import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { describe, expect, it } from 'vitest'

import type { RecordingEvent } from '@/types/api'

import ConvertToScriptDialog from './ConvertToScriptDialog.vue'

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
        Notice: noticeStub,
      },
    },
  })
}

function primaryButton(wrapper: ReturnType<typeof mountDialog>) {
  return wrapper.findAll('button').find((button) => button.text().includes('生成'))
}

describe('ConvertToScriptDialog', () => {
  it('defaults to all nodes and submits without seq filters', async () => {
    const wrapper = mountDialog()
    expect(wrapper.findComponent(inputStub).props('modelValue')).toBe('录制 1 脚本')
    expect(wrapper.text()).toContain('共 5 个节点')
    await primaryButton(wrapper)!.trigger('click')
    expect(wrapper.emitted('submit')?.[0]?.[0]).toEqual({
      name: '录制 1 脚本',
      target_mode: 'point',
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

  it('uses the regenerate copy when the recording already has scripts', () => {
    const wrapper = mountDialog({ hasExistingScript: true })
    expect(wrapper.findComponent(dialogStub).props('title')).toBe('再生成一个脚本')
    expect(primaryButton(wrapper)!.text()).toContain('再生成')
  })
})
