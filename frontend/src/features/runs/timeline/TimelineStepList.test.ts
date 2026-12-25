import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import { formatTimeMs } from './lib/format'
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
  error: { message: '元素未找到' },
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

  it('shows duration, error summary, screenshot count and inline segments instead of standalone node buttons', () => {
    const multiData: RunTimeline = {
      ...data,
      steps: [
        step({
          step_result_id: 1,
          step_id: 's1',
          duration_ms: 5000,
          status: 'failed',
          timing: { before_wait_ms: 1000, exec_ms: 2000, after_wait_ms: 2000, exec_ended_at: '2026-12-24T00:00:08.000Z' },
        }),
        step({ step_result_id: 2, step_id: 's2', name: '等待一秒', duration_ms: 1000, status: 'passed', error: null }),
      ],
    }
    const wrapper = mount(TimelineStepList, { props: { data: multiData, activeStepId: 's2' } })
    const rows = wrapper.findAll('.tl-step-row')
    expect(rows).toHaveLength(2)
    expect(rows[0]!.find('.tl-step-dur').text()).toContain('5.00 s')
    expect(rows[1]!.find('.tl-step-dur').text()).toContain('1.00 s')
    expect(rows[0]!.find('.tl-step-error').text()).toBe('元素未找到')
    expect(rows[0]!.find('.tl-step-shot-count').text()).toContain('截图 1')
    expect(rows[0]!.findAll('.tl-step-bar > i')).toHaveLength(3)
    expect(rows[0]!.find('.tl-step-bar').attributes('title')).toContain('前置等待 1.00 s + 执行 2.00 s + 后置停顿 2.00 s')
    // 起止时间展示完整窗口 [started_at - before_wait_ms, ended_at]（与紫色带和右侧窗口一致）
    expect(rows[0]!.find('.tl-step-time').text()).toContain(formatTimeMs('2026-12-24T00:00:04.000Z'))
    expect(rows[0]!.find('.tl-step-time').text()).toContain(formatTimeMs('2026-12-24T00:00:10.000Z'))
    expect(rows[1]!.find('.tl-step-status').exists()).toBe(false) // 通过不重复打胶囊
    expect(rows[1]!.classes()).toContain('active')
    expect(rows[1]!.find('.tl-step-btn').attributes('aria-pressed')).toBe('true')
  })
})
