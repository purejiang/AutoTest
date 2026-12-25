import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import TimelineStepList from './TimelineStepList.vue'
import type { RunTimeline, TimelineStep } from './types'

const step = (partial: Partial<TimelineStep>): TimelineStep => ({
  step_result_id: 1,
  step_id: 's1',
  name: '点击按钮',
  type: 'click',
  status: 'failed',
  node_address: '',
  started_at: '2026-12-24T00:00:05.000Z',
  ended_at: '2026-12-24T00:00:10.000Z',
  duration_ms: 5000,
  error: null,
  ...partial,
})

const data: RunTimeline = {
  run: {
    id: 1, status: 'failed',
    started_at: '2026-12-24T00:00:00.000Z', ended_at: '2026-12-24T00:00:30.000Z',
    range: { start: '2026-12-24T00:00:00.000Z', end: '2026-12-24T00:00:30.000Z' },
  },
  selection: { start: '2026-12-24T00:00:00.000Z', end: '2026-12-24T00:00:30.000Z', kind: 'full', clipped: false },
  layers: {},
  series: {},
  tracks: {},
  steps: [step({})],
  nodes: {
    failures: [],
    screenshots: [{ artifact_id: 7, ts: '2026-12-24T00:00:08.000Z', step_id: 's1', name: 'shot.png' }],
    network_switches: [{ ts: '2026-12-24T00:00:06.000Z', from: 'wifi', to: 'mobile' }],
    network_density: [],
  },
  evidence: { device_state: { snapshot: null, changes: [] }, network: { items: [], total: 0, next_cursor: null }, screenshots: [], logcat: { items: [], total: 0, next_cursor: null }, events: [] },
  generated_at: '2026-12-24T00:00:31.000Z',
}

describe('TimelineStepList', () => {
  it('uses native buttons for keyboard operation and emits step selection', async () => {
    const wrapper = mount(TimelineStepList, { props: { data } })
    const btn = wrapper.find('.tl-step-btn')
    expect(btn.element.tagName).toBe('BUTTON')
    expect(btn.attributes('aria-pressed')).toBe('false')
    await btn.trigger('click')
    expect(wrapper.emitted('select-step')?.[0][0]).toMatchObject({ step_id: 's1', status: 'failed' })
  })

  it('emits node selections for failures and screenshots', async () => {
    const wrapper = mount(TimelineStepList, { props: { data } })
    await wrapper.find('.tl-node-btn.fail').trigger('click')
    expect(wrapper.emitted('select-node')?.[0]).toEqual([
      { ts: '2026-12-24T00:00:10.000Z', step_id: 's1', name: '点击按钮' },
    ])
    await wrapper.find('.tl-node-btn.shot').trigger('click')
    expect(wrapper.emitted('select-node')?.[1]?.[0]).toMatchObject({ artifact_id: 7 })
  })

  it('shows duration text and relative duration bars per step', () => {
    const multiData: RunTimeline = {
      ...data,
      steps: [
        step({ step_result_id: 1, step_id: 's1', duration_ms: 5000, status: 'passed' }),
        step({ step_result_id: 2, step_id: 's2', name: '等待一秒', duration_ms: 1000, status: 'skipped' }),
      ],
    }
    const wrapper = mount(TimelineStepList, { props: { data: multiData } })
    const rows = wrapper.findAll('.tl-step-row')
    expect(rows).toHaveLength(2)
    expect(rows[0]!.find('.tl-step-dur').text()).toContain('5.00 s')
    expect(rows[1]!.find('.tl-step-dur').text()).toContain('1.00 s')
    expect(rows[0]!.find('.tl-step-bar > i').attributes('style')).toContain('width: 100%')
    expect(rows[1]!.find('.tl-step-bar > i').attributes('style')).toContain('width: 20%')
  })
})
