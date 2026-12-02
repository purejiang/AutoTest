import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { LiveStepRow } from '@/lib/runSteps'

import RunStepRow from './RunStepRow.vue'

function makeRow(overrides: Partial<LiveStepRow> = {}): LiveStepRow {
  return {
    key: 'script:s1:0',
    matchKey: 's1',
    id: 's1',
    name: '点击登录',
    type: 'click',
    index: 0,
    address: '1',
    result: null,
    depth: 0,
    ...overrides,
  }
}

describe('RunStepRow', () => {
  it('orders index, type tag, name/info, then status', () => {
    const wrapper = mount(RunStepRow, {
      props: {
        row: makeRow({ index: 2 }),
        info: 'text=登录 · 120 ms',
        status: { label: '通过', tone: 'green' },
      },
    })
    const classes = Array.from(wrapper.element.children).map((child) => (child as Element).className)
    expect(classes.findIndex((name) => name.includes('step-index'))).toBeLessThan(
      classes.findIndex((name) => name.includes('step-type-tag')),
    )
    expect(classes.findIndex((name) => name.includes('step-type-tag'))).toBeLessThan(
      classes.findIndex((name) => name.includes('step-body')),
    )
    expect(wrapper.find('.step-index').text()).toBe('1')
    expect(wrapper.text()).toContain('点击')
    expect(wrapper.text()).toContain('点击登录')
    expect(wrapper.text()).toContain('text=登录 · 120 ms')
    expect(wrapper.text()).toContain('通过')
  })

  it('keeps the child number and indents instead of using an arrow', () => {
    const wrapper = mount(RunStepRow, {
      props: {
        row: makeRow({
          index: 1,
          address: '1-2',
          depth: 1,
          type: 'wait',
          name: '等待 1s',
          subScriptName: '登录子脚本',
        }),
        info: '1000 ms',
        status: { label: '等待', tone: 'gray' },
      },
    })
    expect(wrapper.find('.step-index').text()).toBe('1-2')
    expect(wrapper.text()).not.toContain('↳')
    expect(wrapper.classes()).toContain('sub-node')
    expect(wrapper.text()).toContain('登录子脚本')
  })

  it('子脚本容器失败只提示"见内部节点"，不重复子节点错误', () => {
    const wrapper = mount(RunStepRow, {
      props: {
        row: makeRow({
          type: 'sub_script',
          result: {
            id: 1,
            step_id: 'p1',
            step_name: '子脚本1',
            step_type: 'sub_script',
            status: 'failed',
            error: { code: 'SUB_SCRIPT_FAILED', message: 'sub script x failed at step c1' },
          } as LiveStepRow['result'],
        }),
        status: { label: '失败', tone: 'red' },
      },
    })
    expect(wrapper.text()).toContain('见内部节点')
    expect(wrapper.text()).not.toContain('sub script x failed')
  })

  it('已按 on_fail 忽略的失败节点显示已忽略 chip', () => {
    const wrapper = mount(RunStepRow, {
      props: {
        row: makeRow({
          address: '1-2',
          result: {
            id: 4,
            step_id: 's2',
            step_name: '截图',
            step_type: 'screenshot',
            status: 'failed',
            error: { code: 'STEP_TIMEOUT', message: 'step s2 timed out', handled: true },
          } as LiveStepRow['result'],
        }),
        status: { label: '失败', tone: 'red' },
      },
    })
    expect(wrapper.text()).toContain('已忽略')
    expect(wrapper.find('.step-index').text()).toBe('1-2')
  })

  it('普通节点失败仍显示原始错误', () => {
    const wrapper = mount(RunStepRow, {
      props: {
        row: makeRow({
          result: {
            id: 2,
            step_id: 's2',
            step_name: '点击',
            step_type: 'click',
            status: 'failed',
            error: { code: 'STEP_TIMEOUT', message: 'step s2 timed out after 8000 ms' },
          } as LiveStepRow['result'],
        }),
        status: { label: '失败', tone: 'red' },
      },
    })
    expect(wrapper.text()).toContain('step s2 timed out')
  })

  it('重试过的节点标出重试次数', () => {
    const wrapper = mount(RunStepRow, {
      props: {
        row: makeRow({
          result: {
            id: 3,
            step_id: 's3',
            step_name: '点击',
            step_type: 'click',
            status: 'passed',
            attempts: 3,
          } as LiveStepRow['result'],
        }),
        status: { label: '通过', tone: 'green' },
      },
    })
    expect(wrapper.find('.retry-chip').text()).toBe('重试 2 次')
  })

  it('shows elapsed left of loading while running', () => {
    const wrapper = mount(RunStepRow, {
      props: {
        row: makeRow(),
        info: 'text=登录',
        status: { label: '运行中', tone: 'blue' },
        running: true,
        current: true,
        elapsedText: '00:07',
      },
    })
    expect(wrapper.find('.step-elapsed').text()).toBe('00:07')
    expect(wrapper.find('.step-spinner').exists()).toBe(true)
    expect(wrapper.find('.step-right .tag').exists()).toBe(false)
    expect(wrapper.classes()).toContain('current')
  })
})
