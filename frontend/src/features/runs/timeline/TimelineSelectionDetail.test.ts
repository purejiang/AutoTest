import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import TimelineSelectionDetail from './TimelineSelectionDetail.vue'
import type { RunTimeline } from './types'

const data: RunTimeline = {
  run: {
    id: 1, status: 'succeeded',
    started_at: '2026-12-24T00:00:00.000Z', ended_at: '2026-12-24T00:00:30.000Z',
    range: { start: '2026-12-24T00:00:00.000Z', end: '2026-12-24T00:00:30.000Z' },
  },
  selection: { start: '2026-12-24T00:00:05.000Z', end: '2026-12-24T00:00:20.000Z', kind: 'custom', clipped: false },
  layers: {
    device_state: { state: 'available' },
    network: { state: 'available' },
    logcat: { state: 'not_enabled', reason: 'capture.logcat disabled' },
    screenshots: { state: 'empty' },
    events: { state: 'available' },
  },
  series: {},
  tracks: {},
  steps: [],
  nodes: { failures: [], screenshots: [], network_switches: [], network_density: [] },
  evidence: {
    device_state: {
      snapshot: {
        sample_ts: '2026-12-24T00:00:00.000Z',
        age_ms: 5000,
        in_window: false,
        device: { model: 'Pixel 9', android: '15', sdk: 35 },
        app: { package: 'com.demo', pss_kb: 2048, rss_kb: 4096 },
        battery: { level: 88, charging: true, temperature_c: 36.5 },
        storage: { use_pct: 64, free_kb: 2048 * 1024 },
        network: { type: 'wifi', airplane: false, mobile_data: true, proxy: null },
      },
      changes: [{ ts: '2026-12-24T00:00:10.000Z', text: '网络切换 wifi → mobile' }],
    },
    network: {
      items: [
        { ts: '2026-12-24T00:00:06.000Z', host: 'api.demo.com', port: 443, scheme: 'https', result: 'connected', duration_ms: 12 },
      ],
      total: 5,
      next_cursor: '1',
    },
    screenshots: [],
    logcat: {
      items: [
        { line: 1, raw: '12-24 00:00:07.123 E Demo FATAL crash', match: true },
        { line: 2, raw: '12-24 00:00:08.123 I Demo ok', match: false },
      ],
      total: 2,
      next_cursor: null,
      coverage: 'indexed',
      q: 'fatal',
    },
    events: [],
  },
  generated_at: '2026-12-24T00:00:31.000Z',
}

const stubs = {
  'el-input': { template: '<input class="stub-input" />' },
  'el-button': { template: '<button class="stub-button"><slot /></button>' },
  'el-table': { template: '<div class="stub-table"><slot /></div>' },
  'el-table-column': { template: '<div />' },
}

describe('TimelineSelectionDetail', () => {
  it('shows snapshot age and window changes', () => {
    const wrapper = mount(TimelineSelectionDetail, {
      props: { data, networkHost: '', networkResult: '', logcatQ: '' },
      global: { stubs },
    })
    expect(wrapper.text()).toContain('5.00 s')
    expect(wrapper.text()).toContain('窗口前最近样本')
    expect(wrapper.text()).toContain('网络切换 wifi → mobile')
    // 设备快照表格化：中文标签 + 格式化值，原始 JSON 折叠
    expect(wrapper.findAll('.tl-snapshot-card')).toHaveLength(5)
    expect(wrapper.text()).toContain('设备型号')
    expect(wrapper.text()).toContain('Pixel 9')
    expect(wrapper.text()).toContain('PSS 内存')
    expect(wrapper.text()).toContain('2.00 MB')
    expect(wrapper.text()).toContain('充电中')
    expect(wrapper.text()).toContain('36.5 ℃')
    expect(wrapper.text()).toContain('Wi-Fi')
    expect(wrapper.find('details.tl-raw-details').exists()).toBe(true)
  })

  it('distinguishes not_enabled from empty and paginates network rows', async () => {
    const wrapper = mount(TimelineSelectionDetail, {
      props: { data, networkHost: '', networkResult: '', logcatQ: '' },
      global: { stubs },
    })
    const tabs = wrapper.findAll('.tl-detail-tabs button')
    await tabs[1].trigger('click')
    expect(wrapper.find('.tl-more').text()).toContain('还有 4 条')
    await wrapper.find('.tl-more').trigger('click')
    expect(wrapper.emitted('network-filter')?.[0]?.[0]).toMatchObject({ cursor: '1' })

    await tabs[3].trigger('click')
    expect(wrapper.text()).toContain('未开启采集')
    expect(wrapper.text()).toContain('capture.logcat disabled')
    expect(wrapper.findAll('mark')).toHaveLength(1)
  })
})
