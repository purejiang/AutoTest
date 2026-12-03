<script setup lang="ts">
// 控制台右栏「自动控制」：运行队列（前端编排）+ 运行变量 + 最近运行 + AI 占位。
// 队列执行全部走 ConsolePage 注入的 runner，不在组件里重复创建运行/WS。
import { computed, ref } from 'vue'

import { useRuns } from '@/api/runs'
import { useScript } from '@/api/scripts'
import type { Script } from '@/types/api'
import { formatRelative, runStatusMeta } from '@/lib/format'
import StatusTag from '@/components/StatusTag.vue'
import SignalIcon from '@/components/SignalIcon.vue'

import RootVariablesPanel from '../RootVariablesPanel.vue'
import AddScriptsDialog from './AddScriptsDialog.vue'
import QueueItemParamsDialog from './QueueItemParamsDialog.vue'
import { useConsoleRunner } from '../lib/consoleContext'
import type { QueueItem, QueueItemStatus } from '../lib/queue'

const props = defineProps<{
  serial: string | null
  deviceName: string | null
}>()

const emit = defineEmits<{
  openRun: [runId: number]
  openAllRuns: []
  openScripts: []
}>()

const runner = useConsoleRunner()
const { queue, startQueue, stop, active, starting, canStart, startError } = runner

const addOpen = ref(false)
const varsOpen = ref(false)
const paramsOpen = ref(false)

const selectedItem = computed<QueueItem | null>(() => queue.selectedItem)
const selectedScript = useScript(computed(() => selectedItem.value?.scriptId))
const selectedScriptData = computed<Script | null>(() => selectedScript.data.value ?? null)

const queuedIds = computed(() => queue.items.map((item) => item.scriptId))

const recentQuery = useRuns({ limit: 5, offset: 0 })
const recentRuns = computed(() => recentQuery.data.value?.items ?? [])

const fullScripts = computed(() => {
  const item = selectedItem.value
  if (!item) return []
  const steps = item.stepCount
  const vars = Object.keys(item.variables)
  return vars.length > 0 ? [`${steps} 步`, `参数覆盖 ${vars.length} 项`] : [`${steps} 步`, '默认参数']
})

const ITEM_STATUS_META: Record<QueueItemStatus, { label: string; tone: string }> = {
  pending: { label: '等待', tone: 'gray' },
  running: { label: '运行中', tone: 'blue' },
  passed: { label: '通过', tone: 'green' },
  failed: { label: '失败', tone: 'red' },
  stopped: { label: '已停止', tone: 'gray' },
  skipped: { label: '跳过', tone: 'gray' },
}

const queueMeta = computed(() => {
  const counts = queue.counts
  return [
    `${counts.pending} 待运行`,
    counts.passed > 0 ? `${counts.passed} 通过` : '',
    counts.failed > 0 ? `${counts.failed} 失败` : '',
    counts.skipped > 0 ? `${counts.skipped} 跳过` : '',
  ]
    .filter(Boolean)
    .join(' · ')
})

function itemStatus(item: QueueItem): { label: string; tone: string } {
  return ITEM_STATUS_META[item.status]
}

function addScripts(scripts: Script[]): void {
  queue.add(
    scripts.map((script) => ({
      scriptId: script.id,
      scriptName: script.name || script.id,
      stepCount: script.step_count ?? script.data?.steps?.length ?? 0,
      variableCount: Object.keys(script.data?.variables ?? {}).length,
    })),
  )
}

function removeItem(item: QueueItem): void {
  queue.remove(item.uid)
}

function clearQueue(): void {
  queue.clear()
}

function selectItem(item: QueueItem): void {
  queue.select(item.uid)
}

function openParams(): void {
  if (!selectedItem.value) return
  paramsOpen.value = true
}

function saveParams(variables: Record<string, string>): void {
  const item = selectedItem.value
  if (!item) return
  queue.setItemVariables(item.uid, variables)
}

function openRun(runId: number): void {
  emit('openRun', runId)
}

const canRun = computed(() => canStart.value && !queue.isEmpty && Boolean(props.serial))
</script>

<template>
  <div class="console-auto">
    <section class="console-sect">
      <div class="console-sect-head">
        <span class="console-sect-title">运行队列</span>
        <span class="tag mono">{{ queue.items.length }}</span>
        <span class="spacer" />
        <el-button
          size="small"
          text
          :disabled="queue.isActive"
          @click="addOpen = true"
        >
          <SignalIcon name="plus" :size="13" /> 添加
        </el-button>
      </div>

      <div v-if="queue.isEmpty" class="console-queue-empty">
        队列为空 · 添加脚本，可一次选多个
      </div>

      <div v-else class="console-queue-list">
        <div
          v-for="(item, index) in queue.items"
          :key="item.uid"
          :class="['console-queue-item', { 'is-active': item.uid === queue.selectedUid }]"
          role="button"
          tabindex="0"
          @click="selectItem(item)"
          @keydown.enter.prevent="selectItem(item)"
        >
          <span class="qi-order">{{ index + 1 }}</span>
          <span class="qi-main">
            <span class="qi-name" :title="item.scriptName">{{ item.scriptName }}</span>
            <span class="qi-meta">{{ item.stepCount }} 步 · {{ itemStatus(item).label }}</span>
          </span>
          <span :class="['tag', itemStatus(item).tone]">{{ itemStatus(item).label }}</span>
          <button
            type="button"
            class="qi-remove"
            title="移出队列"
            :disabled="queue.isActive"
            @click.stop="removeItem(item)"
          >
            <SignalIcon name="x" :size="12" />
          </button>
        </div>
      </div>

      <div class="console-queue-actions">
        <el-button
          class="run-btn"
          type="primary"
          size="small"
          :disabled="!canRun"
          :loading="starting"
          @click="startQueue()"
        >
          <SignalIcon name="play" :size="13" />
          {{ runner.queueMode && queue.isActive ? '队列运行中' : '运行队列' }}
        </el-button>
        <el-button size="small" :disabled="!active" @click="stop()">
          <SignalIcon name="stop" :size="13" /> 停止
        </el-button>
        <el-button size="small" :disabled="queue.isActive || queue.isEmpty" @click="clearQueue()">
          <SignalIcon name="trash" :size="13" />
        </el-button>
      </div>
      <p v-if="startError" class="inline-error" style="margin-top: 6px">{{ startError }}</p>
      <p class="console-hint" style="margin-top: 6px">{{ queueMeta }}</p>
      <p class="console-hint">
        {{ queue.isActive ? '运行中：设备与队列已锁定，可在镜像左下暂停 / 停止。' : '按添加顺序执行 · 失败即停' }}
        <template v-if="!serial"> · 先选择设备</template>
      </p>
    </section>

    <section class="console-sect">
      <div class="console-sect-head">
        <span class="console-sect-title">运行变量</span>
        <span class="console-xs" style="margin-left: auto">
          {{ selectedItem?.scriptName || '未选择队列项' }}
        </span>
      </div>

      <div v-if="!selectedItem" class="console-hint">添加脚本后在这里确认运行参数。</div>
      <template v-else>
        <div class="console-varline">
          <span v-for="value in fullScripts" :key="value" class="console-varchip">{{ value }}</span>
        </div>
        <div style="margin-top: 8px; display: flex; gap: 6px">
          <el-button size="small" :disabled="queue.isActive" @click="openParams()">编辑参数</el-button>
          <el-button size="small" text @click="varsOpen = !varsOpen">
            根变量
          </el-button>
        </div>
        <RootVariablesPanel v-if="varsOpen" style="margin-top: 8px" />
      </template>
    </section>

    <section class="console-sect">
      <div class="console-sect-head">
        <span class="console-sect-title">最近运行</span>
        <span class="spacer" />
        <el-button size="small" text @click="emit('openAllRuns')">全部</el-button>
      </div>

      <p v-if="recentRuns.length === 0" class="console-hint">
        {{ recentQuery.isPending.value ? '加载中…' : '还没有运行记录' }}
      </p>

      <button
        v-for="run in recentRuns"
        :key="run.id"
        type="button"
        class="console-runitem"
        @click="openRun(run.id)"
      >
        <span class="rn">#{{ run.id }}</span>
        <span class="rt" :title="run.script_name">{{ run.script_name || '脚本已删除' }}</span>
        <StatusTag :tone="runStatusMeta(run.status).tone">
          {{ runStatusMeta(run.status).label }}
        </StatusTag>
        <span class="console-xs">{{ formatRelative(run.started_at || run.created_at) }}</span>
      </button>
    </section>

    <section class="console-sect">
      <div class="console-envline">
        <span class="dot" :class="serial ? 'online' : 'idle'" />
        {{ serial ? `运行于 ${deviceName || serial}` : '未选择设备' }}
        <span class="spacer" />
        <button type="button" class="console-xs" style="border: 0; background: transparent; cursor: pointer" @click="emit('openScripts')">
          脚本列表
        </button>
      </div>
    </section>

    <section class="console-sect">
      <div class="console-ai-card">
        <div class="console-ai-head">
          <span class="console-ai-ico"><SignalIcon name="sparkles" :size="14" /></span>
          <span>
            <span class="console-ai-title">AI 助手 <span class="tag violet">规划中</span></span>
            <span class="console-ai-sub">生成脚本 / 分析失败 / 解释日志；当前只预留入口，未接入能力。</span>
          </span>
        </div>
        <div class="console-ai-actions">
          <button type="button" disabled>生成脚本</button>
          <button type="button" disabled>分析失败</button>
          <button type="button" disabled>解释日志</button>
        </div>
      </div>
    </section>

    <AddScriptsDialog
      :open="addOpen"
      :queued-ids="queuedIds"
      @close="addOpen = false"
      @add="addScripts"
    />
    <QueueItemParamsDialog
      :open="paramsOpen"
      :script="selectedScriptData"
      :variables="selectedItem?.variables ?? {}"
      @close="paramsOpen = false"
      @save="saveParams"
    />
  </div>
</template>

<style scoped>
.console-auto {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow-y: auto;
}
</style>