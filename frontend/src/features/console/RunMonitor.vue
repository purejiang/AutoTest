<script setup lang="ts">
import { ArrowLeft, CaretRight, CircleClose, Refresh, VideoPause } from '@element-plus/icons-vue'
import { useQueryClient } from '@tanstack/vue-query'
import { ElMessage, ElMessageBox } from 'element-plus'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'

import { runKeys, usePauseRun, useResumeRun, useRun, useStopRun } from '@/api/runs'
import { useScript } from '@/api/scripts'
import { useRunEventsWs } from '@/api/useRunEventsWs'
import {
  buildLiveStepRows,
  leafProgress,
  subScriptPlansFromEvents,
  type LiveStepRow,
} from '@/lib/runSteps'
import type { StepResult } from '@/types/api'
import {
  formatDuration,
  isTerminalRunStatus,
  runDurationMs,
  runStatusMeta,
  stepStatusMeta,
  stepSubScriptContext,
} from '@/lib/format'
import StatusTag from '@/components/StatusTag.vue'
import Notice from '@/components/Notice.vue'

const props = defineProps<{
  runId: number
  scriptId: string | null
}>()

const emit = defineEmits<{
  back: []
  runningChange: [active: boolean]
  statusChange: [status: string]
}>()

const router = useRouter()
const queryClient = useQueryClient()

const runQuery = useRun(computed(() => props.runId))
const run = computed(() => runQuery.data.value ?? null)
const nodeListRef = ref<HTMLElement | null>(null)

/** 本次运行的变量覆盖（只显示覆盖项，完整生效值在运行详情）。 */
const runVariableOverrides = computed<Array<[string, string]>>(() =>
  Object.entries(run.value?.variables ?? {}),
)
const runVariableTitle = computed(() =>
  runVariableOverrides.value.map(([name, value]) => `${name} = ${value || '（空）'}`).join('\n'),
)
const scriptQuery = useScript(computed(() => props.scriptId ?? run.value?.script_id ?? undefined))
const ws = useRunEventsWs(computed(() => props.runId))

const pauseMutation = usePauseRun(computed(() => props.runId))
const resumeMutation = useResumeRun(computed(() => props.runId))
const stopMutation = useStopRun(computed(() => props.runId))

const liveStatus = computed(() => ws.status.value ?? run.value?.status ?? '')
const statusMeta = computed(() => runStatusMeta(liveStatus.value))
const active = computed(() => ['queued', 'running', 'paused', 'stopping'].includes(liveStatus.value))
const isPaused = computed(() => liveStatus.value === 'paused')
const isRunning = computed(() => liveStatus.value === 'running' || liveStatus.value === 'queued')

const now = ref(Date.now())
let ticker: ReturnType<typeof setInterval> | null = null
onMounted(() => {
  ticker = setInterval(() => {
    now.value = Date.now()
  }, 1000)
})
onBeforeUnmount(() => {
  if (ticker !== null) clearInterval(ticker)
})

watch(
  liveStatus,
  (status) => {
    emit('runningChange', ['queued', 'running', 'paused', 'stopping'].includes(status))
    // 首次加载时 status 为空，保留 AutoPanel 刚创建运行时的 queued 状态，避免徽标闪一下。
    if (status) emit('statusChange', status)
  },
  { immediate: true },
)

watch(
  () => ws.status.value,
  (status) => {
    if (!status) return
    void queryClient.invalidateQueries({ queryKey: runKeys.detail(props.runId) })
    if (isTerminalRunStatus(status)) {
      void queryClient.invalidateQueries({ queryKey: ['runs'] })
    }
  },
)

// 运行中每完成/开始一个节点都刷新详情，否则实时列表只更新状态、不更新步骤（子脚本节点尤其明显）。
const lastEvent = computed(() => ws.events.value.at(-1) ?? null)
watch(
  () => lastEvent.value?.seq,
  () => {
    const event = lastEvent.value
    if (!event) return
    if (event.type.startsWith('step_') || event.type === 'run_state') {
      void runQuery.refetch()
    }
  },
)

const subScriptPlans = computed(() => subScriptPlansFromEvents(ws.events.value))
const stepRows = computed<LiveStepRow[]>(() => {
  const data = run.value
  if (!data) return []
  return buildLiveStepRows(
    scriptQuery.data.value?.data?.steps ?? [],
    data.steps ?? [],
    subScriptPlans.value,
  )
})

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

// 运行中节点列表自动跟随当前节点；子脚本计划展开/结果追加时也会滚到可见区域。
watch(
  () => [currentStepKey.value, stepRows.value.length] as const,
  async () => {
    await nextTick()
    nodeListRef.value
      ?.querySelector<HTMLElement>('.console-node.current')
      ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  },
  { flush: 'post' },
)

const progress = computed(() => leafProgress(stepRows.value, liveStatus.value))
const totalSteps = computed(() => progress.value.total || run.value?.total_steps || 0)
const currentIndex = computed(() => progress.value.current)
const percent = computed(() => progress.value.percent)

const counts = computed(() => {
  // 进度按“可执行叶子节点”统计（子脚本容器不计）；计数与进度保持一致。
  const leaves = stepRows.value.filter((row) => row.type !== 'sub_script')
  const passed = leaves.filter((row) => row.result?.status === 'passed').length
  const failed = leaves.filter(
    (row) => row.result?.status === 'failed' || row.result?.status === 'error',
  ).length
  return { passed, failed }
})

const elapsed = computed(() => {
  const data = run.value
  if (!data) return null
  const fixed = runDurationMs(data)
  if (fixed !== null) return fixed
  if (!data.started_at) return null
  const start = Date.parse(data.started_at)
  return Number.isFinite(start) ? Math.max(0, now.value - start) : null
})

const terminalTitle = computed(() => {
  switch (liveStatus.value) {
    case 'succeeded':
      return '运行完成'
    case 'failed':
      return '运行失败'
    case 'aborted':
      return '运行中止'
    case 'stopped':
      return '运行已停止'
    case 'interrupted':
      return '运行被中断'
    default:
      return '运行结束'
  }
})

function stepStatus(row: LiveStepRow): { label: string; tone: 'gray' | 'blue' | 'green' | 'red' | 'amber' } {
  if (row.result) {
    const meta = stepStatusMeta(row.result.status)
    return { label: meta.label, tone: meta.tone as 'gray' | 'blue' | 'green' | 'red' | 'amber' }
  }
  if (active.value && row.matchKey === currentStepKey.value) return { label: '运行中', tone: 'blue' }
  return { label: '等待', tone: 'gray' }
}

function pause(): void {
  pauseMutation.mutate(undefined, { onSuccess: () => ElMessage.success('已请求暂停') })
}

function resume(): void {
  resumeMutation.mutate({ ack: true }, { onSuccess: () => ElMessage.success('已请求继续运行') })
}

async function stop(): Promise<void> {
  try {
    await ElMessageBox.confirm('停止运行？正在执行的动作最多等待 5s 后强制中断。', '停止运行', {
      type: 'warning',
      confirmButtonText: '停止',
      cancelButtonText: '取消',
    })
  } catch {
    return
  }
  stopMutation.mutate(undefined, { onSuccess: () => ElMessage.success('已请求停止') })
}

function openDetail(): void {
  void router.push(`/runs/${props.runId}`)
}
</script>

<template>
  <div v-if="runQuery.isLoading.value && !run" class="console-run">
    <el-skeleton :rows="6" animated />
  </div>

  <div v-else-if="!run" class="console-run">
    <Notice severity="danger" title="运行信息加载失败" />
    <el-button size="small" style="margin-top: 8px" @click="emit('back')">返回脚本列表</el-button>
  </div>

  <div v-else class="console-run">
    <div class="run-head">
      <div class="run-title">
        <StatusTag :tone="statusMeta.tone">{{ statusMeta.label }}</StatusTag>
        <strong :title="run.script_name || run.script_id || ''">{{
          run.script_name || run.script_id || '—'
        }}</strong>
        <span class="spacer" />
        <span class="mono small muted">{{ elapsed !== null ? formatDuration(elapsed) : '—' }}</span>
      </div>
      <div class="progress" :class="{ green: liveStatus === 'succeeded', red: liveStatus === 'failed' }">
        <span :style="{ width: `${percent}%` }" />
      </div>
      <div class="run-meta">
        <span class="run-device" :title="run.device_serial || ''">
          设备 <b>{{ run.device_serial || '—' }}</b>
        </span>
        <span v-if="runVariableOverrides.length > 0" class="run-vars-chip" :title="runVariableTitle">
          变量 <b>{{ runVariableOverrides.length }}</b>
        </span>
        <span>{{ currentIndex }} / {{ totalSteps }}</span>
        <span
          >通过 <b>{{ counts.passed }}</b></span
        >
        <span
          >失败 <b>{{ counts.failed }}</b></span
        >
        <span
          >耗时 <b>{{ elapsed !== null ? formatDuration(elapsed) : '—' }}</b></span
        >
      </div>
    </div>

    <div class="run-actions">
      <el-button
        v-if="isRunning"
        size="small"
        :icon="VideoPause"
        :loading="pauseMutation.isPending.value"
        @click="pause"
      >
        暂停
      </el-button>
      <el-button
        v-if="isPaused"
        size="small"
        type="primary"
        :icon="CaretRight"
        :loading="resumeMutation.isPending.value"
        @click="resume"
      >
        继续
      </el-button>
      <el-button
        v-if="active"
        size="small"
        type="danger"
        :icon="CircleClose"
        :loading="stopMutation.isPending.value"
        @click="stop"
      >
        停止
      </el-button>
      <el-button size="small" :icon="Refresh" :loading="runQuery.isFetching.value" @click="runQuery.refetch()"
        >刷新</el-button
      >
      <el-button size="small" @click="openDetail">详情</el-button>
    </div>

    <div ref="nodeListRef" class="run-nodes">
      <div
        v-for="row in stepRows"
        :key="row.key"
        :class="[
          'console-node',
          { current: row.matchKey === currentStepKey && active, 'sub-node': row.depth > 0 },
        ]"
      >
        <span class="node-index">{{ row.depth > 0 ? '↳' : row.index + 1 }}</span>
        <span class="node-body">
          <span class="node-name">
            {{ row.name }}
            <span v-if="row.depth" class="sub-script-name">{{ row.subScriptName || '子脚本' }}</span>
          </span>
          <span class="node-sub">
            <span class="mono">{{ row.type }}</span>
            <span v-if="row.result?.duration_ms" class="mono">{{
              formatDuration(row.result.duration_ms)
            }}</span>
          </span>
          <span v-if="row.result?.error?.message" class="inline-error node-error">{{ row.result.error.message }}</span>
        </span>
        <StatusTag class="node-status" :tone="stepStatus(row).tone">{{ stepStatus(row).label }}</StatusTag>
      </div>
      <el-empty v-if="stepRows.length === 0" description="等待步骤数据…" :image-size="48" />
    </div>

    <div v-if="!active" class="run-terminal">
      <strong>{{ terminalTitle }}</strong>
      <div class="terminal-meta">
        <span
          >通过 <b>{{ counts.passed }}</b></span
        >
        <span
          >失败 <b>{{ counts.failed }}</b></span
        >
        <span
          >耗时 <b>{{ elapsed !== null ? formatDuration(elapsed) : '—' }}</b></span
        >
      </div>
      <div class="hint" style="margin-top: 4px">
        <span class="dot" :class="ws.connected.value ? 'live' : 'offline'" />
        {{ ws.connected.value ? '实时连接已连接' : '实时连接已断开' }}
      </div>
    </div>

    <button type="button" class="back-to-list" @click="emit('back')">
      <el-icon><ArrowLeft /></el-icon>返回脚本列表
    </button>
  </div>
</template>

<style scoped>
.console-run {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  height: 100%;
  padding: 12px;
}

.run-head {
  flex: none;
}

.run-title {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.run-title strong {
  min-width: 0;
  overflow: hidden;
  color: var(--ink);
  font-size: 12.5px;
  font-weight: 650;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.run-title .mono {
  flex: none;
  color: var(--muted);
  font-size: 10.5px;
}

.console-run .progress {
  height: 5px;
  margin: 9px 0 7px;
  overflow: hidden;
  border-radius: 3px;
  background: var(--surface-3);
}

.console-run .progress > span {
  display: block;
  height: 100%;
  border-radius: 3px;
  background: var(--accent);
  transition: width 0.3s ease;
}

.console-run .progress.green > span {
  background: var(--green);
}

.console-run .progress.red > span {
  background: var(--red);
}

.console-run .run-meta {
  display: flex;
  align-items: center;
  gap: 11px;
  flex-wrap: wrap;
  margin: 0;
  color: var(--muted);
  font-size: 10.5px;
}

.console-run .run-meta b {
  color: var(--ink);
  font-weight: 650;
}

.run-device {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
}

.run-device b {
  max-width: 180px;
  overflow: hidden;
  font-family: var(--mono);
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.console-run .run-actions {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
  margin: 10px 0 8px;
}

.run-nodes {
  flex: 1;
  min-height: 0;
  margin: 0 -4px;
  padding: 0 4px;
  overflow-y: auto;
}

.console-node {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 7px 5px;
  border-bottom: 1px solid var(--line-soft);
}

.console-node:last-child {
  border-bottom: 0;
}

.console-node.current {
  border-radius: 5px;
  background: var(--accent-soft);
}

.console-node.sub-node {
  padding-left: 20px;
  border-left: 2px solid var(--line-soft);
  margin-left: 6px;
}

.sub-script-name {
  margin-left: 4px;
  padding: 0 5px;
  border-radius: 4px;
  background: var(--surface-2);
  color: var(--muted);
  font-size: 10px;
  font-weight: 500;
}

.node-index {
  flex: none;
  width: 18px;
  padding-top: 2px;
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 9.5px;
  text-align: right;
}

.node-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

.node-name {
  overflow: hidden;
  color: var(--ink);
  font-size: 11.5px;
  font-weight: 550;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.node-sub {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 1px;
  color: var(--muted-2);
  font-size: 9.5px;
}

.node-sub .mono {
  font-size: 9.5px;
}

.node-status {
  flex: none;
  margin-top: 1px;
}

.node-error {
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.run-terminal {
  flex: none;
  margin-top: 8px;
  padding: 9px 10px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--surface-2);
}

.run-terminal strong {
  color: var(--ink);
  font-size: 11.5px;
}

.terminal-meta {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  margin-top: 4px;
  color: var(--muted);
  font-size: 10.5px;
}

.terminal-meta b {
  color: var(--ink);
  font-weight: 650;
}

.back-to-list {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  gap: 5px;
  flex: none;
  height: 26px;
  margin-top: 8px;
  padding: 0 9px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--surface);
  color: var(--muted);
  font-size: 11.5px;
  cursor: pointer;
}

.back-to-list:hover {
  background: var(--surface-2);
  color: var(--ink);
}

@media (max-width: 640px) {
  .console-run {
    padding: 9px;
  }

  .run-device b {
    max-width: 120px;
  }

  .console-run .run-meta {
    gap: 8px;
  }
}

.run-vars-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 0 5px;
  border: 1px solid var(--accent);
  border-radius: 4px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 9.5px;
  cursor: help;
}
</style>
