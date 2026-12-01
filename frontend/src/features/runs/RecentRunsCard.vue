<script setup lang="ts">
// 自动控制里的「最近运行」卡片：最新 3 条，右上「更多」进入简要列表。
import { computed } from 'vue'

import type { Run } from '@/types/api'
import { formatDateTime, formatRelative, runStatusMeta } from '@/lib/format'
import StatusTag from '@/components/StatusTag.vue'

const props = defineProps<{
  runs: Run[]
  loading?: boolean
  error?: string | null
}>()

const emit = defineEmits<{
  more: []
  'open-run': [id: number]
}>()

const items = computed(() => props.runs.slice(0, 3))
const hasItems = computed(() => items.value.length > 0)

function timeOf(run: Run): string {
  return formatRelative(run.started_at || run.created_at)
}

function absoluteTimeOf(run: Run): string {
  return formatDateTime(run.started_at || run.created_at)
}
</script>

<template>
  <section class="recent-card" aria-label="最近运行">
    <div class="recent-head">
      <span class="recent-title">最近运行</span>
      <button v-if="hasItems" type="button" class="recent-more" @click="emit('more')">更多 →</button>
    </div>

    <div v-if="loading && !hasItems" class="recent-hint">加载中…</div>
    <div v-else-if="error" class="recent-hint error">{{ error }}</div>
    <div v-else-if="!hasItems" class="recent-hint">还没有运行记录</div>

    <button
      v-for="run in items"
      :key="run.id"
      type="button"
      class="recent-row"
      :title="`运行 #${run.id} · ${run.script_name || run.script_id || '—'}`"
      @click="emit('open-run', run.id)"
    >
      <span class="recent-name">{{ run.script_name || run.script_id || '—' }}</span>
      <span class="recent-time" :title="absoluteTimeOf(run)">{{ timeOf(run) }}</span>
      <StatusTag class="recent-status" :tone="runStatusMeta(run.status).tone">
        {{ runStatusMeta(run.status).label }}
      </StatusTag>
    </button>
  </section>
</template>

<style scoped>
.recent-card {
  flex: none;
  margin-bottom: 8px;
  padding: 8px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-2);
}

.recent-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
}

.recent-title {
  color: var(--ink);
  font-size: 11.5px;
  font-weight: 650;
}

.recent-more {
  margin-left: auto;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--accent);
  font-size: 10.5px;
  cursor: pointer;
}

.recent-more:hover {
  text-decoration: underline;
}

.recent-hint {
  padding: 4px 2px;
  color: var(--muted-2);
  font-size: 10.5px;
}

.recent-hint.error {
  color: var(--red);
}

.recent-row {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  min-height: 26px;
  padding: 3px 2px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  text-align: left;
  cursor: pointer;
}

.recent-row:hover {
  background: var(--surface-3);
}

.recent-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--ink);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.recent-time {
  flex: none;
  color: var(--muted-2);
  font-size: 9.5px;
}

.recent-status {
  flex: none;
}
</style>
