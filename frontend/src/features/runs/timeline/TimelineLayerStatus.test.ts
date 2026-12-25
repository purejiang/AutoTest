import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import TimelineLayerStatus from './TimelineLayerStatus.vue'
import type { RunTimeline } from './types'

const data: RunTimeline = {
  run: {
    id: 2,
    status: 'succeeded',
    started_at: '2026-12-24T00:00:00.000Z',
    ended_at: '2026-12-24T00:00:30.000Z',
    range: { start: '2026-12-24T00:00:00.000Z', end: '2026-12-24T00:00:30.000Z' },
  },
  selection: {
    start: '2026-12-24T00:00:00.000Z',
    end: '2026-12-24T00:00:30.000Z',
    kind: 'full',
    clipped: false,
  },
  layers: {
    mirror_fps: { state: 'available', reason: null },
    device_state: { state: 'available', reason: null },
    network: { state: 'available', reason: null },
    logcat: { state: 'available', reason: null },
    screenshots: { state: 'failed', reason: 'sample_failed' },
    events: { state: 'not_enabled', reason: null },
    app_fps: { state: 'unsupported', reason: 'unsupported' },
  },
  series: {},
  tracks: {},
  steps: [],
  nodes: { failures: [], screenshots: [], network_switches: [], network_density: [] },
  evidence: {
    device_state: { snapshot: null, changes: [] },
    network: { items: [], total: 0, next_cursor: null },
    screenshots: [],
    logcat: { items: [], total: 0, next_cursor: null },
    events: [],
  },
  generated_at: '2026-12-24T00:00:31.000Z',
}

describe('TimelineLayerStatus', () => {
  it('只汇总一次已采集计数，正常项不重复「已采集」，异常项显示对应文案', () => {
    const wrapper = mount(TimelineLayerStatus, { props: { data } })
    expect(wrapper.find('.tl-layer-summary').text()).toBe('已采集 4/7')
    expect(wrapper.text().split('已采集')).toHaveLength(2)

    const text = wrapper.text()
    expect(text).toContain('不支持')
    expect(text).toContain('采集失败')
    expect(text).toContain('未开启')
    expect(text).not.toContain('设备/系统不支持（unsupported）')

    expect(wrapper.findAll('.tl-layer-item.tone-ok')).toHaveLength(4)
    expect(wrapper.findAll('.tl-layer-item.tone-muted')).toHaveLength(2)
    expect(wrapper.findAll('.tl-layer-item.tone-fail')).toHaveLength(1)
  })

  it('缺少 layers 字段时全部按未开启降级', () => {
    const wrapper = mount(TimelineLayerStatus, { props: { data: { ...data, layers: {} } } })
    expect(wrapper.find('.tl-layer-summary').text()).toBe('已采集 0/7')
    expect(wrapper.findAll('.tl-layer-item.tone-muted')).toHaveLength(7)
  })
})
