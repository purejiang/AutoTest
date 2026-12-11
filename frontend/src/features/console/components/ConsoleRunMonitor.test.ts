import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { computed, nextTick, ref } from 'vue'

import type { StepResult } from '@/types/api'
import { buildLiveStepRows, subScriptPlansFromEvents, type LiveStepRow } from '@/lib/runSteps'

import { CONSOLE_RUNNER_KEY } from '../lib/consoleContext'
import ConsoleRunMonitor from './ConsoleRunMonitor.vue'

const buttonStub = {
  props: ['size', 'type', 'disabled', 'loading'],
  emits: ['click'],
  template: '<button :disabled="disabled" @click="$emit(\'click\')"><slot /></button>',
}

function result(
  partial: Partial<StepResult> & Pick<StepResult, 'id' | 'step_id'>,
): StepResult {
  return {
    run_id: 1,
    step_name: partial.step_id,
    step_type: 'click',
    step_index: 0,
    status: 'passed',
    attempts: 1,
    started_at: null,
    ended_at: null,
    duration_ms: 1,
    error: null,
    output: null,
    ...partial,
  }
}

function childResult(stepId: string, status: StepResult['status'] = 'passed'): StepResult {
  return result({
    id: stepId === 'c1' ? 2 : 3,
    step_id: stepId,
    step_name: stepId,
    status,
    output: {
      sub_script: {
        parent_step_id: 'p1',
        depth: 1,
        script_id: 'child',
        script_name: '子脚本',
      },
    },
  })
}

function rowsWith(results: StepResult[]): LiveStepRow[] {
  const plans = subScriptPlansFromEvents([
    {
      type: 'sub_script_started',
      payload: {
        step_id: 'p1',
        node_path: ['p1'],
        script_id: 'child',
        script_name: '子脚本',
        steps: [
          { id: 'c1', name: '子点击1', type: 'click' },
          { id: 'c2', name: '子点击2', type: 'click' },
        ],
      },
    },
  ])
  return buildLiveStepRows(
    [
      { id: 'p1', name: '调用子脚本', type: 'sub_script' },
      { id: 'p2', name: '后续点击', type: 'click' },
    ],
    results,
    plans,
  )
}

function makeRunner() {
  const stepRows = ref<LiveStepRow[]>(rowsWith([]))
  const currentStepKey = ref('')
  const status = ref('running')
  const paused = ref(false)
  const advancing = ref(false)
  const terminal = ref(false)
  const terminalTitle = ref('成功')
  const isRowRunning = (row: LiveStepRow): boolean =>
    status.value === 'running' && row.matchKey === currentStepKey.value
  const stepStatus = (row: LiveStepRow) => {
    if (row.result) {
      if (row.result.status === 'failed') return { label: '失败', tone: 'red' as const }
      return { label: '通过', tone: 'green' as const }
    }
    if (isRowRunning(row)) return { label: '运行中', tone: 'blue' as const }
    return { label: '等待', tone: 'gray' as const }
  }
  const runner = {
    runId: ref(1),
    runTitle: computed(() => '主脚本'),
    runStatus: computed(() => status.value),
    runStatusMeta: computed(() => ({ label: '运行中', tone: 'blue' as const })),
    currentStepLabel: computed(() => '第 1 / 3 节点'),
    stepRows,
    currentStepKey,
    progressPercent: computed(() => 33),
    progressTone: computed(() => ''),
    counts: computed(() => ({ passed: 0, failed: 0, handled: 0 })),
    terminalTitle: computed(() => terminalTitle.value),
    terminal: computed(() => terminal.value),
    paused: computed(() => paused.value),
    starting: computed(() => false),
    advancing: computed(() => advancing.value),
    startError: ref(null),
    elapsedText: computed(() => '00:01'),
    isRowRunning,
    stepStatus,
    withDuration: (text: string) => text,
    canStart: computed(() => true),
    deviceSerial: computed(() => 'dev-1'),
    rerun: () => undefined,
    closeMonitor: () => undefined,
  }
  return { runner, stepRows, currentStepKey, status, terminal, advancing }
}

function mountMonitor() {
  const state = makeRunner()
  const wrapper = mount(ConsoleRunMonitor, {
    global: {
      provide: { [CONSOLE_RUNNER_KEY as symbol]: state.runner },
      stubs: { 'el-button': buttonStub },
    },
  })
  return { wrapper, ...state }
}

describe('ConsoleRunMonitor 子脚本分层', () => {
  it('未开始时只显示容器行；进入子节点后自动展开', async () => {
    const { wrapper, currentStepKey } = mountMonitor()
    expect(wrapper.findAll('.console-step')).toHaveLength(2)
    expect(wrapper.text()).toContain('调用子脚本')

    currentStepKey.value = 'p1\u0000c1'
    await nextTick()
    expect(wrapper.findAll('.console-step')).toHaveLength(4)
    expect(wrapper.text()).toContain('子点击2')
  })

  it('成功后自动折叠；失败保持展开', async () => {
    const { wrapper, currentStepKey, stepRows } = mountMonitor()
    currentStepKey.value = 'p1\u0000c1'
    await nextTick()

    stepRows.value = rowsWith([
      result({ id: 1, step_id: 'p1', step_name: '调用子脚本', step_type: 'sub_script' }),
      childResult('c1'),
      childResult('c2'),
    ])
    currentStepKey.value = ''
    await nextTick()
    expect(wrapper.findAll('.console-step')).toHaveLength(2)

    stepRows.value = rowsWith([
      result({ id: 1, step_id: 'p1', step_name: '调用子脚本', step_type: 'sub_script' }),
      childResult('c1', 'failed'),
      childResult('c2', 'failed'),
    ])
    await nextTick()
    expect(wrapper.findAll('.console-step')).toHaveLength(4)
    expect(wrapper.text()).toContain('失败')
  })

  it('队列衔接时不显示完成操作，显示准备下一个脚本', async () => {
    const { wrapper, terminal, advancing } = mountMonitor()
    terminal.value = true
    advancing.value = true
    await nextTick()

    expect(wrapper.find('.console-runmon-foot').exists()).toBe(false)
    expect(wrapper.text()).toContain('准备下一个脚本…')
  })

  it('终态且未衔接时显示重新运行 / 关闭', async () => {
    const { wrapper, terminal } = mountMonitor()
    terminal.value = true
    await nextTick()

    expect(wrapper.find('.console-runmon-foot').exists()).toBe(true)
    expect(wrapper.text()).toContain('重新运行')
    expect(wrapper.text()).toContain('关闭')
  })

  it('手动 chevron 可收起/展开当前子脚本', async () => {
    const { wrapper, currentStepKey } = mountMonitor()
    currentStepKey.value = 'p1\u0000c1'
    await nextTick()
    expect(wrapper.findAll('.console-step')).toHaveLength(4)

    await wrapper.find('.console-step .cs-chev').trigger('click')
    expect(wrapper.findAll('.console-step')).toHaveLength(2)

    await wrapper.find('.console-step .cs-chev').trigger('click')
    expect(wrapper.findAll('.console-step')).toHaveLength(4)
  })
})
