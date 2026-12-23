// 控制台运行监控 / 运行详情共用的「实时运行状态」：状态、步骤行、进度、计时、当前步。
// 从 RunMonitor.vue 的逻辑抽出来，供控制台左列监控与镜像传输条复用（不改执行引擎）。
import { useQueryClient } from '@tanstack/vue-query'
import { computed, toValue, watch, type MaybeRefOrGetter } from 'vue'

import { reportKeys } from '@/api/reports'
import { runKeys, useRun } from '@/api/runs'
import { useScript } from '@/api/scripts'
import { useRunEventsWs } from '@/api/useRunEventsWs'
import { useElapsedClock } from '@/composables/useElapsedClock'
import {
  formatDuration,
  isActiveRunStatus,
  isTerminalRunStatus,
  resolveLiveRunStatus,
  runDurationMs,
  runStatusMeta,
  stepStatusMeta,
  type Tone,
} from '@/lib/format'
import type { LiveStepRow } from '@/lib/runSteps'

import { useRunProgress } from './useRunProgress'
import { useRunStepRows } from './useRunStepRows'

export interface LiveRunOptions {
  runId: MaybeRefOrGetter<number | null>
  /** 当前运行对应的脚本 id；缺省时用 run.script_id。 */
  scriptId?: MaybeRefOrGetter<string | null | undefined>
}

/** 控制台运行监控需要的全部派生状态（纯读，不触发暂停/停止）。 */
export function useLiveRun(options: LiveRunOptions) {
  const queryClient = useQueryClient()
  const runId = computed(() => toValue(options.runId) ?? null)
  const runQuery = useRun(computed(() => runId.value ?? undefined))
  const run = computed(() => runQuery.data.value ?? null)
  const scriptId = computed(
    () => toValue(options.scriptId) ?? run.value?.script_id ?? undefined,
  )
  const scriptQuery = useScript(scriptId)
  const ws = useRunEventsWs(computed(() => runId.value))

  // REST 终态优先（终态不可回退）：WS 半死/丢终态事件时不会一直卡在 running，最多等一个轮询周期。
  const liveStatus = computed(() => resolveLiveRunStatus(ws.status.value, run.value?.status ?? null))
  const statusMeta = computed(() => runStatusMeta(liveStatus.value))
  const active = computed(() => isActiveRunStatus(liveStatus.value))
  const isPaused = computed(() => liveStatus.value === 'paused')
  const isRunning = computed(() => liveStatus.value === 'running' || liveStatus.value === 'queued')

  const lastEvent = computed(() => ws.events.value.at(-1) ?? null)

  /** 运行终态：失效运行列表与报告列表（自动报告已先于 run_finished 生成）。 */
  function invalidateOnTerminal(): void {
    void queryClient.invalidateQueries({ queryKey: runKeys.all })
    void queryClient.invalidateQueries({ queryKey: reportKeys.all })
  }

  // 运行中每完成/开始一个节点都刷新详情；WS 终态再刷新一次、并把运行列表与报告列表失效。
  // run_finished 事件可能和状态变更同批到达（由下方事件 watcher 统一失效，这里跳过避免重复）；
  // 若只收到终态 state 帧而没有 run_finished 事件，仍在这里兜底失效报告。
  watch(
    () => ws.status.value,
    (status) => {
      if (!status) return
      if (runId.value !== null) {
        void queryClient.invalidateQueries({ queryKey: runKeys.detail(runId.value) })
      }
      if (isTerminalRunStatus(status) && lastEvent.value?.type !== 'run_finished') {
        invalidateOnTerminal()
      }
    },
  )
  watch(
    () => lastEvent.value,
    (event) => {
      if (!event) return
      if (event.type.startsWith('step_') || event.type === 'run_state') {
        void runQuery.refetch()
      }
      // run_finished 必触发：即使 ws.status 已是终态（终态不重复变更）也刷新报告与运行列表。
      if (event.type === 'run_finished') invalidateOnTerminal()
    },
  )

  const { plans: subScriptPlans, rows: stepRows } = useRunStepRows(
    computed(() => scriptQuery.data.value?.data?.steps ?? []),
    computed(() => run.value?.steps ?? []),
    computed(() => ws.events.value),
  )

  const scriptStepById = computed(
    () => new Map((scriptQuery.data.value?.data?.steps ?? []).map((step) => [step.id, step] as const)),
  )

  /** 子节点 result 要等结束后才有；当前执行中的子节点靠最近一次 step_started 高亮。 */
  const currentStepKey = computed(() => {
    for (let index = ws.events.value.length - 1; index >= 0; index -= 1) {
      const event = ws.events.value[index]
      if (event.type === 'step_started') {
        const payload = event.payload ?? {}
        const stepId = String(payload.step_id ?? '')
        const meta = payload.sub_script
        if (meta && typeof meta === 'object') {
          const parent = String((meta as Record<string, unknown>).parent_step_id ?? '')
          if (parent) return `${parent}\u0000${stepId}`
        }
        return stepId
      }
      if (event.type === 'step_finished') return ''
    }
    return run.value?.current_step_id ?? ''
  })

  /** 最近一次 step_started 的时间，用于当前步的实时耗时。 */
  const currentStepStartedAt = computed(() => {
    for (let index = ws.events.value.length - 1; index >= 0; index -= 1) {
      const event = ws.events.value[index]
      if (event.type === 'step_started') return event.created_at
      if (event.type === 'step_finished') return null
    }
    return null
  })

  const { totalSteps, currentIndex, percent, progressTone, terminalTitle, counts } = useRunProgress(
    stepRows,
    computed(() => liveStatus.value),
    computed(() => run.value?.total_steps ?? 0),
  )

  const elapsed = useElapsedClock({
    startedAt: computed(() => run.value?.started_at ?? null),
    running: computed(() => liveStatus.value === 'running' || liveStatus.value === 'queued'),
    fixedMs: computed(() => (run.value ? runDurationMs(run.value) : null)),
  })
  const elapsedText = computed(() => (run.value ? elapsed.text.value : '—'))

  const currentStepClock = useElapsedClock({
    startedAt: currentStepStartedAt,
    running: computed(() => liveStatus.value === 'running' && Boolean(currentStepKey.value)),
  })
  const currentStepElapsedText = computed(() => currentStepClock.text.value)

  /** 「第 N / M 节点」：运行中展示当前节点（已完成数 + 1），终态展示已完成数。 */
  const currentStepLabel = computed(() => {
    if (totalSteps.value <= 0) return '等待节点'
    const current = active.value
      ? Math.min(currentIndex.value + 1, totalSteps.value)
      : Math.min(currentIndex.value, totalSteps.value)
    return `第 ${Math.max(1, current)} / ${totalSteps.value} 节点`
  })

  /** 当前正在执行的步骤名（传输条 title/读屏用）。 */
  const currentStepName = computed(() => {
    const running = stepRows.value.find((row) => row.matchKey === currentStepKey.value)
    if (running) return running.name
    const step = scriptStepById.value.get(currentStepKey.value)
    return step?.name ?? ''
  })

  function withDuration(text: string, row: LiveStepRow): string {
    const duration = row.result?.duration_ms
    return [text, duration ? formatDuration(duration) : ''].filter(Boolean).join(' · ')
  }

  function stepStatus(row: LiveStepRow): { label: string; tone: Tone } {
    if (row.result) {
      const meta = stepStatusMeta(row.result.status)
      return { label: meta.label, tone: meta.tone }
    }
    if (active.value && row.matchKey === currentStepKey.value) {
      return liveStatus.value === 'paused'
        ? { label: '已暂停', tone: 'amber' }
        : { label: '运行中', tone: 'blue' }
    }
    return { label: '等待', tone: 'gray' }
  }

  function isRowRunning(row: LiveStepRow): boolean {
    return liveStatus.value === 'running' && row.matchKey === currentStepKey.value
  }

  return {
    runId,
    runQuery,
    run,
    scriptQuery,
    ws,
    liveStatus,
    statusMeta,
    active,
    isPaused,
    isRunning,
    stepRows,
    subScriptPlans,
    scriptStepById,
    currentStepKey,
    currentStepStartedAt,
    totalSteps,
    currentIndex,
    percent,
    progressTone,
    terminalTitle,
    counts,
    elapsed,
    elapsedText,
    currentStepElapsedText,
    currentStepLabel,
    currentStepName,
    withDuration,
    stepStatus,
    isRowRunning,
  }
}
