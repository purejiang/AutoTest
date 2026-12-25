import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import TimelineSelectionDetail from './TimelineSelectionDetail.vue'
import type { RunTimeline, TimelineStep } from './types'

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
    logcat: { state: 'not_enabled' },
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
    screenshots: [{ artifact_id: 7, ts: '2026-12-24T00:00:08.000Z', step_id: 's1', name: 'shot.png', url: '/shot.png' }],
    logcat: {
      items: [
        { line: 1, ts: '2026-12-24T00:00:07.123Z', raw: '12-24 00:00:07.123 E Demo FATAL crash', match: true },
        { line: 2, ts: '2026-12-24T00:00:08.123Z', raw: '12-24 00:00:08.123 I Demo ok', match: false },
      ],
      total: 2,
      next_cursor: null,
      coverage: 'indexed',
      q: 'fatal',
    },
    events: [
      {
        ts: '2026-12-24T00:00:09.000Z',
        event_type: 'when_result',
        text: '{"met":true,"waited_ms":36,"step_id":"s1"}',
        raw: { met: true, waited_ms: 36, step_id: 's1' },
      },
    ],
  },
  generated_at: '2026-12-24T00:00:31.000Z',
}

const failedStep: TimelineStep = {
  step_result_id: 3,
  step_id: 's1',
  name: '点击登录',
  type: 'click',
  status: 'failed',
  node_address: '1',
  started_at: '2026-12-24T00:00:05.000Z',
  ended_at: '2026-12-24T00:00:06.500Z',
  duration_ms: 1500,
  timing: { before_wait_ms: 200, exec_ms: 1200, after_wait_ms: 100, exec_ended_at: '2026-12-24T00:00:06.200Z' },
  error: { code: 'NOT_FOUND', message: '未找到登录按钮' },
}

const stubs = {
  'el-input': { template: '<input class="stub-input" />' },
  'el-button': { template: '<button class="stub-button"><slot /></button>' },
  'el-table': { template: '<div class="stub-table"><slot /></div>' },
  'el-table-column': { template: '<div />' },
  'el-alert': { props: ['title'], template: '<div class="stub-alert">{{ title }}<slot /></div>' },
}

function mountDetail(props: Record<string, unknown> = {}) {
  return mount(TimelineSelectionDetail, {
    props: { data, networkHost: '', networkResult: '', logcatQ: '', ...props },
    global: { stubs },
  })
}

function clickTab(wrapper: ReturnType<typeof mountDetail>, label: string) {
  const tab = wrapper.findAll('.tl-detail-tabbar button').find((b) => b.text().includes(label))
  if (!tab) throw new Error(`tab ${label} not found`)
  return tab.trigger('click')
}

describe('TimelineSelectionDetail', () => {
  it('defaults to 概览 summarizing what happened in the window (events/screenshots/network/changes/logcat)', () => {
    const wrapper = mountDetail({ selectedStep: failedStep, canClear: true })
    expect(wrapper.text()).not.toContain('窗口内发生的事')
    expect(wrapper.text()).toContain('点击登录')
    expect(wrapper.text()).toContain('未找到登录按钮')
    expect(wrapper.text()).toContain('前置等待 200 ms + 执行 1.20 s + 后置停顿 100 ms')
    expect(wrapper.find('.tl-detail-error').exists()).toBe(true)

    // 默认概览直接呈现窗口内各类事件，无需切 tab
    expect(wrapper.find('.tl-ov').exists()).toBe(true)
    expect(wrapper.text()).toContain('网络切换 wifi → mobile')
    expect(wrapper.text()).toContain('api.demo.com')
    expect(wrapper.text()).toContain('FATAL crash')
    expect(wrapper.text()).toContain('条件结果')
  })

  it('emits clear-selection and switches between detailed tabs', async () => {
    const wrapper = mountDetail({ selectedStep: failedStep, canClear: true })
    await wrapper.find('.tl-detail-head-actions .stub-button').trigger('click')
    expect(wrapper.emitted('clear-selection')).toHaveLength(1)

    await clickTab(wrapper, '连接记录')
    expect(wrapper.find('.tl-more').text()).toContain('还有 4 条')
    await wrapper.find('.tl-more').trigger('click')
    expect(wrapper.emitted('network-filter')?.[0]?.[0]).toMatchObject({ cursor: '1' })

    await clickTab(wrapper, 'logcat')
    expect(wrapper.text()).toContain('未开启采集')
    expect(wrapper.findAll('mark')).toHaveLength(1)
  })

  it('shows window changes before snapshot in 设备状态 tab and formatted snapshot cards', async () => {
    const wrapper = mountDetail()
    await clickTab(wrapper, '设备状态')
    const text = wrapper.text()
    expect(text.indexOf('窗口内状态变化')).toBeLessThan(text.indexOf('窗口起点快照'))
    expect(text).toContain('网络切换 wifi → mobile')
    expect(text).toContain('5.00 s')
    expect(text).toContain('窗口前最近样本')
    expect(wrapper.findAll('.tl-snapshot-card')).toHaveLength(5)
    expect(text).toContain('Pixel 9')
    expect(text).toContain('2.00 MB')
    expect(text).toContain('充电中')
    expect(text).toContain('Wi-Fi')
    expect(wrapper.find('details.tl-raw-details').exists()).toBe(true)
  })

  it('renders events with readable labels and summaries instead of raw JSON', async () => {
    const wrapper = mountDetail()
    await clickTab(wrapper, '运行事件')
    const row = wrapper.find('.tl-event-row')
    expect(row.text()).toContain('条件结果')
    expect(row.text()).toContain('36ms')
    expect(row.text()).not.toContain('{"met"')
    expect(row.attributes('title')).toContain('step_id')
  })
})
