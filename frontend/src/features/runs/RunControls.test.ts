import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

import type { RunDetail } from '@/types/api'

vi.mock('@/api/runs', () => {
  const mutation = () => ({
    mutate: vi.fn(),
    mutateAsync: vi.fn().mockResolvedValue({}),
    isPending: ref(false),
  })
  return {
    usePauseRun: mutation,
    useResumeCheck: mutation,
    useResumeRun: mutation,
    useStopRun: mutation,
    useDebugRun: mutation,
  }
})

import RunControls from './RunControls.vue'

const buttonStub = {
  name: 'ElButton',
  emits: ['click'],
  template: '<button class="fake-button" @click="$emit(\'click\')"><slot /></button>',
}

function mountControls(status = 'failed') {
  const run = {
    id: 30,
    script_id: 's',
    status,
    steps: [
      { step_id: 's1', step_name: '点击', step_type: 'click', status: 'failed' },
      { step_id: 's2', step_name: '等待', step_type: 'wait', status: 'pending' },
    ],
  } as unknown as RunDetail
  return mount(RunControls, {
    props: { run, liveStatus: status },
    global: {
      stubs: {
        'el-button': buttonStub,
        'el-dialog': true,
        'el-alert': true,
      },
    },
  })
}

describe('RunControls', () => {
  it('does not expose the temporarily hidden run-from-node UI', () => {
    const wrapper = mountControls('failed')
    expect(wrapper.text()).not.toContain('从节点重跑')
    expect(wrapper.text()).not.toContain('run_from')
  })

  it('keeps pause, step and stop controls while running', () => {
    const wrapper = mountControls('running')
    const labels = wrapper.findAll('.fake-button').map((button) => button.text())
    expect(labels).toContain('暂停')
    expect(labels).toContain('单步执行')
    expect(labels).toContain('停止')
  })

  it('keeps resume and continue controls while paused', () => {
    const wrapper = mountControls('paused')
    const labels = wrapper.findAll('.fake-button').map((button) => button.text())
    expect(labels).toContain('恢复（先检查）')
    expect(labels).toContain('继续执行')
    expect(labels).toContain('停止')
  })
})
