import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { RecordingEvent } from '@/types/api'

import RecordingStepsPanel from './RecordingStepsPanel.vue'

function event(seq: number, kind: string, confidence: 'high' | 'low' = 'high'): RecordingEvent {
  return {
    seq,
    kind,
    payload: {
      node: { by: 'text', value: seq === 1 ? '登录' : '搜索' },
    },
    confidence,
    created_at: new Date(Date.UTC(2026, 11, 2, 10, 0, seq)).toISOString(),
  }
}

const events = [event(1, 'tap'), event(2, 'input', 'low')]

const checkboxStub = {
  props: ['modelValue', 'indeterminate', 'disabled'],
  emits: ['change'],
  template: '<label class="checkbox-stub"></label>',
}
const buttonStub = {
  props: ['disabled', 'loading', 'type', 'plain', 'text', 'size'],
  emits: ['click'],
  template: '<button :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
}
const statusTagStub = {
  props: ['tone'],
  template: '<span class="status-tag"><slot /></span>',
}

function mountPanel(props: Record<string, unknown> = {}) {
  return mount(RecordingStepsPanel, {
    props: {
      events,
      eventCount: 2,
      currentSeq: null,
      selectedSeqs: [],
      startedAt: '2026-12-02T10:00:00.000Z',
      ...props,
    },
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
  it('renders time / type / description / target per row', () => {
    const wrapper = mountPanel()
    const rows = wrapper.findAll('.rec-step')
    expect(rows).toHaveLength(2)
    expect(rows[0]!.text()).toContain('00:01.0')
    expect(rows[0]!.text()).toContain('CLICK')
    expect(rows[0]!.text()).toContain('点击「登录」')
    expect(rows[0]!.text()).toContain('text=登录')
    expect(rows[1]!.text()).toContain('INPUT')
    expect(rows[1]!.classes()).toContain('is-low')
  })

  it('shows the event sequence number so users can tell which step it is', () => {
    const wrapper = mountPanel()
    const rows = wrapper.findAll('.rec-step')
    expect(rows[0]!.find('.rseq').text()).toBe('1')
    expect(rows[1]!.find('.rseq').text()).toBe('2')
    expect(rows[0]!.find('.rseq').attributes('title')).toBe('第 1 步')
    // seq 与列表顺序一致（按 seq 排序）
    const seqs = wrapper.findAll('.rseq').map((node) => node.text())
    expect(seqs).toEqual(['1', '2'])
  })

  it('highlights the current row and emits select on click', async () => {
    const wrapper = mountPanel({ currentSeq: 2 })
    const rows = wrapper.findAll('.rec-step')
    expect(rows[1]!.classes()).toContain('is-current')
    await rows[0]!.trigger('click')
    expect(wrapper.emitted('select')?.[0]).toEqual([1])
  })

  it('supports multi-select mode with batch actions', async () => {
    const wrapper = mountPanel({ selectable: true, selectedSeqs: [1] })
    const boxes = wrapper.findAllComponents(checkboxStub)
    // 行复选框在前（0..n-1），批量条「全选」在最后。
    expect(wrapper.findAll('.rec-step.has-check')).toHaveLength(2)
    expect(boxes).toHaveLength(3)
    await boxes[1]!.vm.$emit('change', true)
    expect(wrapper.emitted('update:selectedSeqs')?.[0]).toEqual([[1, 2]])
    await boxes[1]!.vm.$emit('change', false)
    expect(wrapper.emitted('update:selectedSeqs')?.[1]).toEqual([[1]])

    await boxes[2]!.vm.$emit('change', true)
    expect(wrapper.emitted('update:selectedSeqs')?.[2]).toEqual([[1, 2]])
    const buttons = wrapper.findAll('button')
    const generate = buttons.find((button) => button.text().includes('生成脚本'))
    const remove = buttons.find((button) => button.text().includes('删除选中'))
    await generate!.trigger('click')
    await remove!.trigger('click')
    expect(wrapper.emitted('generate')).toHaveLength(1)
    expect(wrapper.emitted('delete-selected')).toHaveLength(1)
  })
})