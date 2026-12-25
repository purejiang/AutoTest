// 控制台运行编排器：
// - 队列：按添加顺序串行创建运行（POST /api/runs），fail-fast，终态后自动下一项；
// - 单脚本：快捷脚本/运行参数弹窗直接起一个独立运行，不影响队列；
// - 运行控制：暂停/继续/停止复用现有 mutation 与 WS 事件流，不改执行引擎；
// - DEVICE_BUSY(409) 时退避重试（上一项收尾/镜像释放通常几百毫秒）。
// - 由 AppLayout 持有（见 layouts/AppLayout.vue），切页面不卸载；队列衔接窗口
//   （advancing）与「运行已创建、状态未到」（awaitingState）都算 locked，避免短暂解锁。
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  computed,
  ref,
  toValue,
  watch,
  type ComputedRef,
  type MaybeRefOrGetter,
  type Ref,
} from 'vue'

import { describeApiError, toApiError } from '@/api/client'
import { useActiveRun, useStartRun } from '@/api/runs'
import type { Script } from '@/types/api'
import { isTerminalRunStatus } from '@/lib/runStatus'
import type { LiveStepRow } from '@/lib/runSteps'
import { useRunQueueStore } from '@/stores/runQueue'
import { useLiveRun } from '@/features/runs/useLiveRun'
import { useRunActions } from '@/features/runs/useRunActions'
import type { StatusMeta, Tone } from '@/lib/format'
import type { RunProgressCounts } from '@/features/runs/useRunProgress'

import {
  decideQueueAdvance,
  isRetryableStartError,
  nextPendingItem,
  queueItemStatusFromRun,
  type QueueItem,
} from '../lib/queue'

export type ConsoleRunMode = 'queue' | 'single'

export interface SingleRunTarget {
  script: Script
  variables: Record<string, string>
}

/** 启动 API 的最大尝试次数（仅 DEVICE_BUSY/CONFLICT 会重试）。 */
const START_ATTEMPTS = 3
const RETRY_BASE_MS = 1200

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms)
  })
}

function overridesOf(variables: Record<string, string>): Record<string, string> | undefined {
  return Object.keys(variables).length > 0 ? variables : undefined
}

export interface ConsoleRunner {
  // ---- 队列 ----
  queue: ReturnType<typeof useRunQueueStore>
  readonly queueMode: boolean
  // ---- 当前运行监控 ----
  runId: Ref<number | null>
  monitorVisible: ComputedRef<boolean>
  active: ComputedRef<boolean>
  paused: ComputedRef<boolean>
  terminal: ComputedRef<boolean>
  starting: ComputedRef<boolean>
  /** 队列两项之间的衔接窗口（终态后、下一项创建前）。 */
  advancing: ComputedRef<boolean>
  /** 运行中且未暂停（含启动/衔接/等待状态）：UI 应锁定手动控制。 */
  locked: ComputedRef<boolean>
  startError: Ref<string | null>
  runTitle: ComputedRef<string>
  runStatus: ComputedRef<string>
  runStatusMeta: ComputedRef<StatusMeta>
  elapsedText: ComputedRef<string>
  elapsedMs: ComputedRef<number>
  currentStepLabel: ComputedRef<string>
  currentStepName: ComputedRef<string>
  stepRows: ComputedRef<LiveStepRow[]>
  currentStepKey: ComputedRef<string>
  progressPercent: ComputedRef<number>
  /** 当前运行已完成的可执行叶子节点数 / 总叶子节点数（队列项内进度用）。 */
  doneSteps: ComputedRef<number>
  totalSteps: ComputedRef<number>
  counts: ComputedRef<RunProgressCounts>
  terminalTitle: ComputedRef<string>
  progressTone: ComputedRef<string>
  currentStepElapsedText: ComputedRef<string>
  deviceSerial: ComputedRef<string | null>
  stepStatus: (row: LiveStepRow) => { label: string; tone: Tone }
  isRowRunning: (row: LiveStepRow) => boolean
  withDuration: (text: string, row: LiveStepRow) => string
  // ---- 入口/控制 ----
  startQueue: () => Promise<void>
  startSingleScript: (script: Script, variables?: Record<string, string>) => Promise<void>
  rerun: () => Promise<void>
  pause: () => void
  resume: () => void
  stop: () => Promise<void>
  closeMonitor: () => void
  canStart: ComputedRef<boolean>
}

export function useQueueRunner(options: {
  serial: MaybeRefOrGetter<string | null | undefined>
}): ConsoleRunner {
  const queue = useRunQueueStore()
  const serial = computed(() => toValue(options.serial) ?? null)
  const startMutation = useStartRun()

  const mode = ref<ConsoleRunMode | null>(null)
  const runId = ref<number | null>(null)
  const runScriptId = ref<string | null>(null)
  const runTitle = ref('')
  const startError = ref<string | null>(null)
  const starting = ref(false)
  /** 队列终态后到下一项创建之间的衔接窗口：仍算「运行中」，UI 不解锁。 */
  const advancing = ref(false)
  /** 运行已创建、但该 run 的实时/REST 状态尚未到达：仍算「运行中」，避免误判完成。 */
  const awaitingState = ref(false)
  const stopRequested = ref(false)
  /** 已经处理过终态的 runId，避免 WS/轮询/主动停止三路重复推进队列。 */
  let terminalHandledFor: number | null = null
  let lastSingle: SingleRunTarget | null = null

  const live = useLiveRun({ runId, scriptId: runScriptId })
  // 控制台挂载时校准「后端还有没有活跃运行」：离开控制台期间运行可能已经结束，
  // 而队列状态（Pinia 内存态）还停在 running —— 不校准就会出现「队列停了、右侧仍显示运行中，
  // 刷新才好」。这里同时负责两种恢复：
  //   1) 后端还有活跃运行 → 接管监控，后续终态照常推进队列；
  //   2) 后端没有活跃运行但队列说自己在跑 → 把当前项标 stopped、回落到 stopped。
  const activeRunQuery = useActiveRun(serial, { enabled: computed(() => Boolean(serial.value)) })
  const { pauseMutation, resumeMutation, stopMutation } = useRunActions(
    computed(() => runId.value ?? undefined),
  )

  const monitorVisible = computed(() => runId.value !== null)
  const active = computed(() => runId.value !== null && live.active.value)
  const paused = computed(() => active.value && live.isPaused.value)
  // 终态只认明确的终态状态：runId 已创建但 WS/REST 状态还没到时不能当成「已结束」，
  // 否则队列衔接/启动窗口会短暂露出重新运行、关闭等可操作按钮。
  const terminal = computed(
    () => runId.value !== null && isTerminalRunStatus(live.liveStatus.value),
  )
  /**
   * 从「准备启动」到「运行真正进入活跃/终态」之间的所有窗口：
   * 启动请求中、队列衔接中、运行已创建但状态未到、以及活跃运行本身。
   */
  const inFlight = computed(
    () =>
      starting.value ||
      advancing.value ||
      awaitingState.value ||
      (runId.value !== null && !terminal.value),
  )
  /** 运行中且未暂停（含启动/衔接/等待状态）：镜像、手动控制、设备切换应锁定。 */
  const locked = computed(() => !paused.value && inFlight.value)
  const runStatus = computed(() => live.liveStatus.value)
  const runStatusMeta = computed(() => live.statusMeta.value)
  const currentQueueItem = computed<QueueItem | null>(() => (mode.value === 'queue' ? queue.currentItem : null))
  const displayTitle = computed(
    () => runTitle.value || currentQueueItem.value?.scriptName || live.run.value?.script_name || '运行监控',
  )
  const canStart = computed(() => !inFlight.value && Boolean(serial.value))

  /** 进入运行监控：清掉上一次的终态处理标记。 */
  function beginRun(runMode: ConsoleRunMode, scriptId: string, scriptName: string): void {
    mode.value = runMode
    terminalHandledFor = null
    runScriptId.value = scriptId
    runTitle.value = scriptName
    startError.value = null
    stopRequested.value = false
  }

  function resetMonitor(): void {
    runId.value = null
    runScriptId.value = null
    runTitle.value = ''
    startError.value = null
    stopRequested.value = false
    advancing.value = false
    awaitingState.value = false
    live.ws.clear()
  }

  // ---------------------------------------------------------------- 队列执行
  async function startQueue(): Promise<void> {
    if (queue.items.length === 0) {
      ElMessage.warning('先添加脚本到运行队列')
      return
    }
    if (inFlight.value) {
      ElMessage.warning('已有运行进行中，请先停止或等待结束')
      return
    }
    if (!serial.value) {
      ElMessage.warning('请先在控制台选择一台设备')
      return
    }
    if (!queue.canEdit) {
      ElMessage.warning('队列运行中，不能修改队列')
      return
    }
    queue.resetStatuses()
    queue.setStatus('running')
    mode.value = 'queue'
    advancing.value = false
    awaitingState.value = false
    await runNextQueueItem()
  }

  async function runNextQueueItem(): Promise<void> {
    const item = nextPendingItem(queue.items)
    if (!item) {
      advancing.value = false
      queue.setStatus('done')
      queue.setCurrent(null)
      if (runId.value === null) ElMessage.success('运行队列已完成')
      return
    }
    queue.setItem(item.uid, 'running')
    queue.setCurrent(item.uid)
    beginRun('queue', item.scriptId, item.scriptName)
    starting.value = true
    startError.value = null

    const variables = overridesOf(item.variables)
    for (let attempt = 1; attempt <= START_ATTEMPTS; attempt += 1) {
      try {
        const run = await startMutation.mutateAsync({
          script_id: item.scriptId,
          serial: serial.value ?? undefined,
          variables,
        })
        runId.value = run.id
        // 运行已创建，但实时状态可能还没到：保持锁定，直到 liveStatus 给出明确状态。
        awaitingState.value = true
        starting.value = false
        advancing.value = false
        return
      } catch (error) {
        const apiError = toApiError(error)
        const retryable = isRetryableStartError(apiError.code)
        if (retryable && attempt < START_ATTEMPTS) {
          startError.value = `设备占用中，正在重试（${attempt}/${START_ATTEMPTS - 1}）…`
          await delay(RETRY_BASE_MS * attempt)
          continue
        }
        starting.value = false
        advancing.value = false
        startError.value = describeApiError(error)
        queue.setItem(item.uid, 'failed')
        queue.setStatus('failed')
        queue.skipPending()
        queue.setCurrent(item.uid)
        break
      }
    }
  }

  // ---------------------------------------------------------------- 单脚本
  async function startSingleScript(script: Script, variables: Record<string, string> = {}): Promise<void> {
    if (!serial.value) {
      ElMessage.warning('请先在控制台选择一台设备')
      return
    }
    if (inFlight.value) {
      ElMessage.warning('已有运行进行中，请先停止或等待结束')
      return
    }
    mode.value = 'single'
    lastSingle = { script, variables }
    beginRun('single', script.id, script.name || script.id)
    starting.value = true
    advancing.value = false
    awaitingState.value = false
    startError.value = null
    try {
      const run = await startMutation.mutateAsync({
        script_id: script.id,
        serial: serial.value ?? undefined,
        variables: overridesOf(variables),
      })
      runId.value = run.id
      // 与队列一致：run 已创建后先保持锁定，等 liveStatus 到达再决定完成/运行中。
      awaitingState.value = true
    } catch (error) {
      startError.value = describeApiError(error)
      mode.value = null
      ElMessage.error(`启动运行失败：${startError.value}`)
    } finally {
      starting.value = false
    }
  }

  // ---------------------------------------------------------------- 终态推进
  async function handleTerminal(status: string): Promise<void> {
    const id = runId.value
    if (id === null || terminalHandledFor === id) return
    terminalHandledFor = id
    awaitingState.value = false
    if (mode.value === 'single') {
      advancing.value = false
      if (status === 'succeeded') ElMessage.success(`运行 #${id} 已完成`)
      else ElMessage.warning(`运行 #${id} 已结束`)
      return
    }
    const currentUid = queue.currentUid
    const item = currentQueueItem.value
    if (!currentUid || !item || item.status !== 'running') return
    // 以本次运行实际叶子节点数校正队列项快照，后续队列总进度才能按各脚本真实节点数汇总。
    const liveTotal = live.totalSteps.value
    if (liveTotal > 0) queue.setItemStepCount(currentUid, liveTotal)
    const itemStatus = queueItemStatusFromRun(status)
    queue.setItem(currentUid, itemStatus)
    const advance = decideQueueAdvance(queue.items, itemStatus)
    if (advance.continueNext) {
      queue.setStatus('running')
      // 下一项创建前仍保持「运行中」锁定，避免 600ms 衔接窗口露出可操作状态。
      advancing.value = true
      await delay(600)
      if (mode.value === 'queue' && !stopRequested.value) {
        await runNextQueueItem()
      } else {
        advancing.value = false
      }
      return
    }
    advancing.value = false
    if (advance.queueState === 'done') {
      queue.setStatus('done')
      ElMessage.success(`运行队列已完成（${queue.items.length} 个脚本）`)
      return
    }
    queue.skipPending()
    queue.setStatus(advance.queueState)
    const failedItem = queue.items.find((entry) => entry.uid === currentUid)
    ElMessage.warning(
      advance.queueState === 'failed'
        ? `队列已停止：${failedItem?.scriptName ?? '脚本'} 运行失败`
        : '队列已停止',
    )
  }

  watch(
    () => live.liveStatus.value,
    (status) => {
      // 任何明确状态都说明「运行已创建但状态未到」的等待结束了。
      if (status) awaitingState.value = false
      if (!status) return
      const id = runId.value
      // 停止已生效 / 这个 run 的终态已经处理过：迟到的 run_state（stopping、断线重连回放）
      // 不能把队列徽标再改回「运行中」，否则要刷新页面才恢复。
      const settled = id !== null && terminalHandledFor === id
      if (mode.value === 'queue' && !settled && !stopRequested.value) {
        if (status === 'paused') queue.setStatus('paused')
        else if (status === 'running' || status === 'queued' || status === 'stopping') queue.setStatus('running')
      }
      if (isTerminalRunStatus(status)) void handleTerminal(status)
    },
  )

  // 运行列表刷新后左侧监控/最近运行要能拿到终态与步骤结果。
  watch(
    () => live.runQuery.data.value?.status,
    (status) => {
      if (status && isTerminalRunStatus(status)) void handleTerminal(status)
    },
  )

  // ---------------------------------------------------------------- 挂载校准
  function adoptActiveRun(active: { id: number; script_id?: string | null; script_name?: string | null }, status: string): void {
    mode.value = queue.currentUid ? 'queue' : 'single'
    runId.value = active.id
    runScriptId.value = active.script_id ?? null
    runTitle.value = active.script_name || ''
    starting.value = false
    advancing.value = false
    awaitingState.value = false
    stopRequested.value = false
    terminalHandledFor = null
    if (mode.value === 'queue') {
      queue.setStatus(status === 'paused' ? 'paused' : 'running')
    }
  }

  function retireStaleQueue(): void {
    advancing.value = false
    awaitingState.value = false
    const currentUid = queue.currentUid
    if (currentUid) {
      const item = queue.items.find((entry) => entry.uid === currentUid)
      if (item && (item.status === 'running' || item.status === 'pending')) {
        queue.setItem(currentUid, 'stopped')
      }
    }
    queue.skipPending()
    queue.setStatus('stopped')
    queue.setCurrent(null)
    mode.value = null
    ElMessage.info('队列运行已结束（离开控制台期间完成），已同步状态')
  }

  watch(
    () => [activeRunQuery.data.value, activeRunQuery.isFetchedAfterMount.value] as const,
    ([payload, fetchedAfterMount]) => {
      if (starting.value) return
      // 只认「本次挂载后真正拉到的」数据：useQuery 挂载瞬间会先回放缓存（可能是离开控制台
      // 前那次「活跃运行」快照），照它恢复监控就会「监控明明关了、切页回来又冒出来，
      // 而且监控的还是旧运行」。等 isFetchedAfterMount 变真再决定。
      if (!fetchedAfterMount) return
      const active = payload?.run ?? null
      if (active) {
        if (runId.value !== null) return
        adoptActiveRun(active, active.status)
        return
      }
      // 没有活跃运行：队列状态还停在运行中 → 运行已在别处结束，收尾并解锁队列。
      if (runId.value === null && queue.isActive) retireStaleQueue()
    },
    { immediate: true },
  )
  // 运行结束（终态）后 activeRunQuery 会返回 null；上面那条 watch 只在 payload 变化时触发，
  // 这里补一个兜底：队列仍 active 且没有本地 run 时，主动刷新一次。
  watch(
    () => runId.value,
    (id) => {
      if (id === null) void activeRunQuery.refetch()
    },
  )

  // ---------------------------------------------------------------- 控制
  function pause(): void {
    if (runId.value === null || !live.isRunning.value) return
    pauseMutation.mutate(undefined, {
      onSuccess: () => {
        if (mode.value === 'queue') queue.setStatus('paused')
        ElMessage.success('已请求暂停')
      },
    })
  }

  function resume(): void {
    if (runId.value === null || !live.isPaused.value) return
    resumeMutation.mutate(
      { ack: true },
      {
        onSuccess: () => {
          if (mode.value === 'queue') queue.setStatus('running')
          ElMessage.success('已请求继续运行')
        },
      },
    )
  }

  async function stop(): Promise<void> {
    if (runId.value === null || (!active.value && !advancing.value)) return
    try {
      await ElMessageBox.confirm(
        advancing.value
          ? '停止队列？下一项尚未开始。'
          : mode.value === 'queue'
            ? '停止当前运行并终止整个队列？'
            : '停止当前运行？',
        '停止运行',
        { type: 'warning', confirmButtonText: '停止', cancelButtonText: '取消' },
      )
    } catch {
      return
    }
    // 确认期间衔接窗口可能已经结束；重新按当前状态决定是取消队列还是停止下一项。
    if (advancing.value) {
      stopRequested.value = true
      advancing.value = false
      awaitingState.value = false
      queue.skipPending()
      queue.setStatus('stopped')
      queue.setCurrent(null)
      resetMonitor()
      // resetMonitor 会清 stopRequested；600ms 延迟里的 handleTerminal 还需要它来阻止下一项。
      stopRequested.value = true
      mode.value = null
      ElMessage.success('已停止队列')
      return
    }
    const id = runId.value
    if (id === null || !active.value) return
    stopRequested.value = true
    try {
      await stopMutation.mutateAsync()
      terminalHandledFor = id
      if (mode.value === 'queue') {
        const currentUid = queue.currentUid
        if (currentUid) {
          const item = queue.items.find((entry) => entry.uid === currentUid)
          if (item?.status === 'running') queue.setItem(currentUid, 'stopped')
        }
        queue.skipPending()
        queue.setStatus('stopped')
      }
      ElMessage.success('已请求停止')
    } catch {
      // 错误由全局提示处理
    }
  }

  async function rerun(): Promise<void> {
    if (!canStart.value) return
    if (mode.value === 'queue' || (mode.value === null && queue.items.length > 0 && queue.currentUid)) {
      queue.resetStatuses()
      await startQueue()
      return
    }
    const target = lastSingle
    if (!target) return
    await startSingleScript(target.script, target.variables)
  }

  function closeMonitor(): void {
    if (inFlight.value) return
    resetMonitor()
    mode.value = null
    queue.setCurrent(null)
    queue.setStatus('idle')
  }

  return {
    queue,
    get queueMode() {
      return mode.value === 'queue'
    },
    runId,
    monitorVisible,
    active,
    paused,
    terminal,
    starting: computed(() => starting.value),
    advancing: computed(() => advancing.value),
    locked,
    startError,
    runTitle: displayTitle,
    runStatus,
    runStatusMeta,
    elapsedText: live.elapsedText,
    elapsedMs: live.elapsed.elapsed,
    currentStepLabel: live.currentStepLabel,
    currentStepName: live.currentStepName,
    stepRows: live.stepRows,
    currentStepKey: live.currentStepKey,
    progressPercent: live.percent,
    doneSteps: live.currentIndex,
    totalSteps: live.totalSteps,
    counts: live.counts,
    terminalTitle: live.terminalTitle,
    progressTone: live.progressTone,
    currentStepElapsedText: live.currentStepElapsedText,
    deviceSerial: computed(() => serial.value),
    stepStatus: live.stepStatus,
    isRowRunning: live.isRowRunning,
    withDuration: live.withDuration,
    startQueue,
    startSingleScript,
    rerun,
    pause,
    resume,
    stop,
    closeMonitor,
    canStart,
  }
}
