<script setup lang="ts">
// AutoPanel 的最近运行简要列表：约 20 条，点击进运行详情；底部「全部」跳运行记录页。
import { ArrowLeft, Refresh } from '@element-plus/icons-vue'

import type { Run } from '@/types/api'
import {
  formatDateTime,
  formatDuration,
  formatRelative,
  runDurationMs,
  runStatusMeta,
} from '@/lib/format'
import StatusTag from '@/components/StatusTag.vue'

const props = defineProps<{
  runs: Run[]
  loading?: boolean
  error?: string | null
}>()

const emit = defineEmits<{
  back: []
  refresh: []
  'open-run': [id: number]
  'open-live': [run: Run]
  all: []
}>()

function durationText(run: Run): string {
  if (run.status === 'running' || run.status === 'paused' || run.status === 'queued') return '进行中'
  const duration = runDurationMs(run)
  return duration === null ? '—' : formatDuration(duration)
}

function countText(value: number | undefined): string {
  return typeof value === 'number' ? String(value) : '—'
}

function timeText(run: Run): string {
  return formatRelative(run.started_at || run.created_at)
}

function absoluteTimeText(run: Run): string {
  return formatDateTime(run.started_at || run.created_at)
}

function isActive(run: Run): boolean {
  return run.status === 'queued' || run.status === 'running' || run.status === 'paused' || run.status === 'stopping'
}
</script>

<template>
  <div class="recent-list-view">
    <div class="recent-list-head">
      <el-button text size="small" :icon="ArrowLeft" @click="emit('back')">脚本</el-button>
      <h2>运行记录</h2>
      <span class="count-pill">{{ props.runs.length }}</span>
      <span class="spacer" />
      <el-tooltip content="刷新运行记录" placement="bottom">
        <el-button size="small" :icon="Refresh" circle :loading="props.loading" @click="emit('refresh')" />
      </el-tooltip>
    </div>

    <div class="recent-list-body">
      <div v-if="props.loading && props.runs.length === 0" class="recent-list-hint">加载中…</div>
      <div v-else-if="props.error" class="recent-list-hint error">{{ props.error }}</div>
      <div v-else-if="props.runs.length === 0" class="recent-list-hint">还没有运行记录</div>

      <div
        v-for="run in props.runs"
        :key="run.id"
        role="button"
        tabindex="0"
        class="recent-list-row"
        :title="`运行 #${run.id} · ${run.script_name || run.script_id || '—'}`"
        @click="emit('open-run', run.id)"
        @keydown.enter.prevent="emit('open-run', run.id)"
        @keydown.space.prevent="emit('open-run', run.id)"
      >
        <span class="run-row-main">
          <span class="run-row-title">
            <span class="run-row-name">{{ run.script_name || run.script_id || '—' }}</span>
            <StatusTag :tone="runStatusMeta(run.status).tone">{{ runStatusMeta(run.status).label }}</StatusTag>
          </span>
          <span class="run-row-meta">
            <span class="mono">#{{ run.id }}</span>
            <span>{{ durationText(run) }}</span>
            <span>通过 {{ countText(run.summary?.passed_steps) }}</span>
            <span>失败 {{ countText(run.summary?.failed_steps) }}</span>
            <span class="run-row-device" :title="run.device_serial">{{ run.device_serial || '—' }}</span>
          </span>
          <span class="run-row-time" :title="absoluteTimeText(run)">{{ timeText(run) }}</span>
        </span>
        <span v-if="isActive(run)" class="run-row-live">
          <el-button text size="small" type="primary" @click.stop="emit('open-live', run)">实时</el-button>
        </span>
      </div>
    </div>

    <div class="recent-list-foot">
      <el-button class="recent-list-all" type="primary" plain size="small" @click="emit('all')">
        全部运行记录
      </el-button>
    </div>
  </div>
</template>

<style scoped>
.recent-list-view {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  padding: 12px;
}

.recent-list-head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
  margin-bottom: 8px;
}

.recent-list-head h2 {
  margin: 0;
  color: var(--ink);
  font-size: 13px;
  font-weight: 650;
}

.recent-list-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  overflow-y: auto;
}

.recent-list-hint {
  padding: 12px 4px;
  color: var(--muted-2);
  font-size: 11px;
}

.recent-list-hint.error {
  color: var(--red);
}

.recent-list-row {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  width: 100%;
  padding: 7px 6px;
  border: 0;
  border-bottom: 1px solid var(--line-soft);
  background: transparent;
  text-align: left;
  cursor: pointer;
}

.recent-list-row:hover {
  background: var(--surface-2);
}

.run-row-main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.run-row-title {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.run-row-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--ink);
  font-size: 11.5px;
  font-weight: 550;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.run-row-meta {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  color: var(--muted-2);
  font-size: 9.5px;
}

.run-row-device {
  max-width: 110px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.run-row-time {
  color: var(--muted-2);
  font-size: 9.5px;
}

.run-row-live {
  flex: none;
  padding-top: 1px;
}

.recent-list-foot {
  flex: none;
  padding-top: 8px;
  border-top: 1px solid var(--line-soft);
}

.recent-list-all {
  width: 100%;
}
</style>
