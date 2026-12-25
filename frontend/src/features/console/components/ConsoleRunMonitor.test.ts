import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { computed, nextTick, reactive, ref } from 'vue'

import type { StepResult } from '@/types/api'
import { buildLiveStepRows, subScriptPlansFromEvents, type LiveStepRow } from '@/lib/runSteps'

import { CONSOLE_RUNNER_KEY } from '../lib/consoleContext'
import type { QueueItem, QueueItemStatus } from '../lib/queue'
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

function queueItem(
  uid: string,
  name: string,
  stepCount: number,
  status: QueueItemStatus = 'pending',
): QueueItem {
  return {
    uid,
    scriptId: `script-${uid}`,
    scriptName: name,
    stepCount,
    variableCount: 0,
    variables: {},
    status,
  }
}

function makeRunner() {
  const stepRows = ref<LiveStepRow[]>(rowsWith([]))
  const currentStepKey = ref('')
  const status = ref('running')
  const paused = ref(false)
  const advancing = ref(false)
  const terminal = ref(false)
  const terminalTitle = ref('成功')
  const queueMode = ref(false)
  const queue = reactive({ items: [] as QueueItem[], currentUid: null as string | null })
  const progressPercent = ref(33)
  const doneSteps = ref(1)
  const totalSteps = ref(3)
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
    progressPercent: computed(() => progressPercent.value),
    doneSteps: computed(() => doneSteps.value),
    totalSteps: computed(() => totalSteps.value),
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
    queue,
    get queueMode() {
      return queueMode.value
    },
    rerun: () => undefined,
    closeMonitor: () => undefined,
  }
  return {
    runner,
    stepRows,
    currentStepKey,
    status,
    terminal,
    advancing,
    queueMode,
    queue,
    progressPercent,
    doneSteps,
    totalSteps,
  }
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
    expect(wrapper.findAll('.console-step.is-failed')).toHaveLength(2)
  })

  it('节点右侧只显示耗时，不重复「通过」等状态文案', async () => {
    const { wrapper, stepRows } = mountMonitor()
    stepRows.value = rowsWith([
      result({
        id: 1,
        step_id: 'p1',
        step_name: '调用子脚本',
        step_type: 'sub_script',
        duration_ms: 1500,
      }),
    ])
    await nextTick()

    const duration = wrapper.find('.console-step .cs-dur').text()
    expect(duration).toContain('1.50 s')
    expect(duration).not.toContain('通过')
    expect(wrapper.text()).not.toContain('通过')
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

describe('ConsoleRunMonitor 队列模式', () => {
  it('按脚本分组展示：当前脚本展开节点，完成后折叠并展开下一个', async () => {
    const {
      wrapper,
      queueMode,
      queue,
      stepRows,
      doneSteps,
      totalSteps,
      progressPercent,
    } = mountMonitor()
    queueMode.value = true
    queue.items = [
      queueItem('q1', '登录脚本', 2, 'running'),
      queueItem('q2', '下单脚本', 4, 'pending'),
    ]
    queue.currentUid = 'q1'
    stepRows.value = rowsWith([
      result({ id: 1, step_id: 'p1', step_name: '调用子脚本', step_type: 'sub_script' }),
    ])
    doneSteps.value = 1
    totalSteps.value = 2
    progressPercent.value = 50
    await nextTick()

    expect(wrapper.text()).toContain('运行队列')
    const items = wrapper.findAll('.cq-item')
    expect(items).toHaveLength(2)
    expect(items[0]!.classes()).toContain('is-current')
    expect(items[0]!.find('.cq-steps').exists()).toBe(true)
    expect(items[0]!.findAll('.console-step').length).toBeGreaterThan(0)
    expect(items[1]!.find('.cq-steps').exists()).toBe(false)

    // 每个脚本项右侧显示脚本内进度；顶部显示加权总进度（1 / 6 ≈ 17%）
    expect(wrapper.findAll('.cq-progress-text').map((node) => node.text())).toEqual(['1/2', '0/4'])
    expect(wrapper.find('.console-runmon-meta').text()).toContain('17%')
    expect(wrapper.find('.console-runbar > i').attributes('style')).toContain('width: 17%')

    // 第一个脚本完成 → 折叠；第二个脚本开始 → 展开
    queue.items[0]!.status = 'passed'
    queue.items[1]!.status = 'running'
    queue.currentUid = 'q2'
    doneSteps.value = 2
    totalSteps.value = 4
    progressPercent.value = 50
    await nextTick()

    const nextItems = wrapper.findAll('.cq-item')
    expect(nextItems[0]!.classes()).toContain('is-done')
    expect(nextItems[0]!.find('.cq-steps').exists()).toBe(false)
    expect(nextItems[1]!.classes()).toContain('is-current')
    expect(nextItems[1]!.find('.cq-steps').exists()).toBe(true)
    expect(wrapper.findAll('.cq-progress-text').map((node) => node.text())).toEqual(['2/2', '2/4'])
    expect(wrapper.find('.console-runmon-meta').text()).toContain('67%')
    expect(wrapper.find('.console-runbar > i').attributes('style')).toContain('width: 67%')
  })

  it('队列总进度按每个脚本的节点数汇总，不看单个脚本节点数', async () => {
    const { wrapper, queueMode, queue, stepRows, doneSteps, totalSteps, progressPercent, terminal } =
      mountMonitor()
    queueMode.value = true
    queue.items = [
      queueItem('q1', '脚本1', 4, 'passed'),
      queueItem('q2', '脚本2', 15, 'running'),
    ]
    queue.currentUid = 'q2'
    stepRows.value = rowsWith([
      result({ id: 1, step_id: 'p1', step_name: '调用子脚本', step_type: 'sub_script' }),
    ])
    doneSteps.value = 7
    totalSteps.value = 15
    progressPercent.value = 47
    await nextTick()

    // 4（脚本1全完成）+ 7（脚本2进行中）= 11 / 19 节点
    const meta = wrapper.find('.console-runmon-meta')
    expect(meta.text()).toContain('11 / 19 节点')
    expect(meta.text()).toContain('58%')
    expect(wrapper.find('.console-runbar > i').attributes('style')).toContain('width: 58%')
    expect(wrapper.findAll('.cq-progress-text').map((node) => node.text())).toEqual(['4/4', '7/15'])

    // 运行完成：页脚按 19 个节点汇总，而不是最后一个脚本的 15
    terminal.value = true
    queue.items[1]!.status = 'passed'
    doneSteps.value = 15
    progressPercent.value = 100
    await nextTick()
    expect(wrapper.find('.console-runmon-foot').text()).toContain('全部 19 / 19 节点')
    expect(wrapper.find('.console-runmon-foot').text()).toContain('已完成 2 / 2 个脚本')
  })

  it('脚本完成后折叠，点击脚本项可手动展开节点回看', async () => {
    const { wrapper, queueMode, queue, stepRows } = mountMonitor()
    queueMode.value = true
    queue.items = [
      queueItem('q1', '脚本1', 2, 'running'),
      queueItem('q2', '脚本2', 4, 'pending'),
    ]
    queue.currentUid = 'q1'
    stepRows.value = rowsWith([
      result({ id: 1, step_id: 'p1', step_name: '调用子脚本', step_type: 'sub_script' }),
    ])
    await nextTick()

    // 第一个脚本结束、切换到第二个脚本后，第一个脚本默认折叠
    queue.items[0]!.status = 'passed'
    queue.items[1]!.status = 'running'
    queue.currentUid = 'q2'
    await nextTick()

    let items = wrapper.findAll('.cq-item')
    expect(items[0]!.find('.cq-steps').exists()).toBe(false)

    // 点击第一个脚本项展开其节点快照
    await items[0]!.find('.cq-head').trigger('click')
    await nextTick()
    items = wrapper.findAll('.cq-item')
    expect(items[0]!.find('.cq-steps').exists()).toBe(true)
    expect(items[0]!.findAll('.console-step').length).toBeGreaterThan(0)
    expect(items[0]!.text()).toContain('调用子脚本')

    // 再点一次折叠
    await items[0]!.find('.cq-head').trigger('click')
    await nextTick()
    expect(wrapper.findAll('.cq-item')[0]!.find('.cq-steps').exists()).toBe(false)
  })
})
