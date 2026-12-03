import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { RecordingEvent } from '@/types/api'

import RecordingStepsPanel from './RecordingStepsPanel.vue'

function event(seq: number, kind: string, confidence: 'high' | 'low' = 'high'): RecordingEvent {
  return {
    seq,
    kind,
    payload: {
      x: seq * 10,
      y: seq * 20,
      screenshot: seq === 1 ? '/artifacts/1.jpg' : null,
    },
    confidence,
    created_at: '2026-12-02T10:00:01Z',
  }
}

const events = [event(1, 'tap'), event(2, 'key', 'low')]

const checkboxStub = {
  props: ['modelValue', 'indeterminate'],
  emits: ['change'],
  template: '<label class="checkbox-stub"></label>',
}
const buttonStub = {
  props: ['disabled', 'loading', 'type', 'plain', 'text', 'size'],
  emits: ['click'],
  template: '<button @click="$emit(\'click\')"><slot /></button>',
}
const statusTagStub = {
  props: ['tone'],
  template: '<span class="status-tag"><slot /></span>',
}

function mountPanel(props: Record<string, unknown> = {}) {
  return mount(RecordingStepsPanel, {
    props: { events, eventCount: 2, selectedSeq: null, selectedSeqs: [], ...props },
    global: {
      stubs: {
        'el-checkbox': checkboxStub,
        'el-button': buttonStub,
        StatusTag: statusTagStub,
      },
    },
  })
}

describe('RecordingStepsPanel', () => {
  it('renders one row per event with screenshot and low-confidence marker', () => {
    const wrapper = mountPanel()
    const rows = wrapper.findAll('.step-row')
    expect(rows).toHaveLength(2)
    expect(rows[0].find('.step-thumb').exists()).toBe(true)
    expect(rows[1].classes()).toContain('is-low')
    expect(rows[0].text()).toContain('#1')
    expect(rows[0].text()).toContain('点击 tap')
  })

  it('emits select when a row is clicked and marks the selected row', async () => {
    const wrapper = mountPanel({ selectedSeq: 2 })
    expect(wrapper.findAll('.step-row')[1].classes()).toContain('is-selected')
    await wrapper.findAll('.step-row')[0].trigger('click')
    expect(wrapper.emitted('select')?.[0]).toEqual([1])
  })

  it('toggles a single row and all rows through the checkboxes', async () => {
    const wrapper = mountPanel({ selectedSeqs: [2] })
    const boxes = wrapper.findAllComponents(checkboxStub)
    await boxes[1].vm.$emit('change', true)
    expect(wrapper.emitted('update:selectedSeqs')?.[0]).toEqual([[1, 2]])
    await boxes[1].vm.$emit('change', false)
    expect(wrapper.emitted('update:selectedSeqs')?.[1]).toEqual([[2]])

    const toolbar = boxes[0]
    await toolbar.vm.$emit('change', true)
    expect(wrapper.emitted('update:selectedSeqs')?.[2]).toEqual([[1, 2]])
    await toolbar.vm.$emit('change', false)
    expect(wrapper.emitted('update:selectedSeqs')?.[3]).toEqual([[]])
  })

  it('shows batch actions for the selection and emits them', async () => {
    const wrapper = mountPanel({ selectedSeqs: [1, 2] })
    const buttons = wrapper.findAll('button')
    const generate = buttons.find((button) => button.text().includes('生成脚本'))
    const remove = buttons.find((button) => button.text().includes('删除选中'))
    expect(generate).toBeTruthy()
    expect(remove).toBeTruthy()
    await generate!.trigger('click')
    await remove!.trigger('click')
    expect(wrapper.emitted('generate')).toHaveLength(1)
    expect(wrapper.emitted('delete-selected')).toHaveLength(1)
  })
})
