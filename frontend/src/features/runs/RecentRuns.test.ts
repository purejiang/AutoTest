import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { Run } from '@/types/api'

import RecentRunsCard from './RecentRunsCard.vue'
import RecentRunsList from './RecentRunsList.vue'

const buttonStub = {
  name: 'ElButton',
  emits: ['click'],
  template: '<button class="fake-button" @click="$emit(\'click\', $event)"><slot /></button>',
}
const passthrough = { template: '<div><slot /></div>' }

function makeRun(id: number, overrides: Partial<Run> = {}): Run {
  return {
    id,
    script_id: 'script-1',
    script_name: `脚本 ${id}`,
    device_serial: 'serial-1',
    status: 'succeeded',
    started_at: '2026-11-30T10:00:00+08:00',
    ended_at: '2026-11-30T10:00:10+08:00',
    current_step_id: null,
    step_index: 1,
    total_steps: 1,
    error: null,
    summary: { passed_steps: 1, failed_steps: 0, duration_ms: 10_000, total_steps: 1 },
    created_at: '2026-11-30T10:00:00+08:00',
    ...overrides,
  }
}

describe('RecentRunsCard', () => {
  it('shows at most three runs and emits more/open-run', async () => {
    const runs = [makeRun(4), makeRun(3), makeRun(2), makeRun(1)]
    const wrapper = mount(RecentRunsCard, { props: { runs } })
    expect(wrapper.findAll('.recent-row')).toHaveLength(3)
    expect(wrapper.text()).not.toContain('脚本 1')
    await wrapper.find('.recent-more').trigger('click')
    expect(wrapper.emitted('more')).toHaveLength(1)
    await wrapper.findAll('.recent-row')[0].trigger('click')
    expect(wrapper.emitted('open-run')?.[0]).toEqual([4])
  })

  it('shows an empty state without a more button', () => {
    const wrapper = mount(RecentRunsCard, { props: { runs: [] } })
    expect(wrapper.text()).toContain('还没有运行记录')
    expect(wrapper.find('.recent-more').exists()).toBe(false)
  })
})

describe('RecentRunsList', () => {
  function mountList(runs: Run[]) {
    return mount(RecentRunsList, {
      props: { runs },
      global: { stubs: { 'el-button': buttonStub, 'el-tooltip': passthrough } },
    })
  }

  it('renders run fields and emits open-run / all / back', async () => {
    const wrapper = mountList([makeRun(30)])
    expect(wrapper.text()).toContain('#30')
    expect(wrapper.text()).toContain('脚本 30')
    expect(wrapper.text()).toContain('通过 1')
    expect(wrapper.text()).toContain('失败 0')
    expect(wrapper.text()).toContain('serial-1')
    await wrapper.find('.recent-list-row').trigger('click')
    expect(wrapper.emitted('open-run')?.[0]).toEqual([30])
    const all = wrapper.findAll('button').find((button) => button.text().includes('全部运行记录'))
    await all?.trigger('click')
    expect(wrapper.emitted('all')).toHaveLength(1)
    const back = wrapper.findAll('button').find((button) => button.text() === '脚本')
    await back?.trigger('click')
    expect(wrapper.emitted('back')).toHaveLength(1)
  })

  it('only shows the live action for active runs', async () => {
    const wrapper = mountList([makeRun(1), makeRun(2, { status: 'running', summary: null })])
    const rows = wrapper.findAll('.recent-list-row')
    expect(rows[0].find('.run-row-live').exists()).toBe(false)
    expect(rows[1].find('.run-row-live').exists()).toBe(true)
    await rows[1].find('.run-row-live .fake-button').trigger('click')
    expect(wrapper.emitted('open-live')?.[0]?.[0]).toMatchObject({ id: 2, status: 'running' })
  })
})
