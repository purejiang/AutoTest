<script setup lang="ts">
// 脚本列表表格 + 批量条 + 分页（受控子组件）。
// 多选状态、来源筛选、排序/分页由父级 ScriptsPage 持有；本组件只展示与发事件。
import { computed } from 'vue'
import { CopyDocument, Delete, Document, Download } from '@element-plus/icons-vue'

import { formatDateTime, formatShortDateTime, runStatusMeta, sourceMeta } from '@/lib/format'
import type { Script } from '@/types/api'
import EmptyState from '@/components/EmptyState.vue'
import HelpTip from '@/components/HelpTip.vue'
import SignalIcon from '@/components/SignalIcon.vue'
import StatusTag from '@/components/StatusTag.vue'

import { formatDurationShort, formatRunTimestamp, scriptMetaText } from './lib/scriptList'

const props = defineProps<{
  /** 当前页 + 来源筛选后的行。 */
  scripts: Script[]
  loading: boolean
  selectedIds: string[]
  averageDurations: Record<string, number>
  /** 服务端搜索结果总数（搜索命中数，不受当前页筛选影响）。 */
  total: number
  page: number
  pageSize: number
  searchActive: boolean
  filterActive: boolean
  batchBusy: boolean
  deletePending: boolean
  /** 回收站条数：为 0 时列表空态不提示恢复入口。 */
  trashCount: number
}>()

const emit = defineEmits<{
  'toggle-row': [id: string, checked: boolean]
  'toggle-all': [checked: boolean]
  'update:page': [page: number]
  'open-editor': [script: Script]
  'run-script': [script: Script]
  'open-run': [runId: number]
  'open-origin': [script: Script]
  'row-command': [command: string, script: Script]
  'batch-run': []
  'batch-duplicate': []
  'batch-export': []
  'batch-delete': []
  'clear-selection': []
  create: []
  import: []
  'clear-filters': []
  'open-trash': []
}>()

const selectedSet = computed(() => new Set(props.selectedIds))
// 表头全选/半选：只统计当前可见（筛选后）行。
const headerSelection = computed<'none' | 'some' | 'all'>(() => {
  let count = 0
  for (const script of props.scripts) {
    if (selectedSet.value.has(script.id)) count += 1
  }
  if (count === 0) return 'none'
  return count === props.scripts.length ? 'all' : 'some'
})

function isSelected(id: string): boolean {
  return selectedSet.value.has(id)
}

function handlePageChange(next: number): void {
  emit('update:page', next)
}

function handleRowClick(row: Script): void {
  emit('open-editor', row)
}

function lastRunTitle(run: NonNullable<Script['last_run']>): string {
  const parts = [`运行 #${run.id}`]
  if (run.error?.message) parts.push(run.error.message)
  return parts.join(' · ')
}

function rowClassName({ row }: { row: Script }): string {
  return isSelected(row.id) ? 'is-selected' : ''
}

function openOrigin(script: Script): void {
  if (script.origin_recording_id) emit('open-origin', script)
}
</script>

<template>
  <div class="card table-card">
    <div v-if="selectedIds.length > 0" class="batch-bar">
      <SignalIcon name="check" :size="13" />
      <strong>已选择 {{ selectedIds.length }} 项</strong>
      <span class="small">批量运行按勾选顺序加入控制台队列</span>
      <span class="spacer" />
      <button class="batch-action" type="button" @click="emit('batch-run')">
        <SignalIcon name="play" :size="12" />运行
      </button>
      <button
        class="batch-action"
        type="button"
        :disabled="batchBusy"
        @click="emit('batch-duplicate')"
      >
        <SignalIcon name="copy" :size="12" />复制
      </button>
      <button class="batch-action" type="button" @click="emit('batch-export')">
        <SignalIcon name="download" :size="12" />导出
      </button>
      <button
        class="batch-action danger"
        type="button"
        :disabled="deletePending"
        @click="emit('batch-delete')"
      >
        <SignalIcon name="trash" :size="12" />删除
      </button>
      <button
        class="icon-btn batch-clear"
        type="button"
        title="取消选择"
        aria-label="取消选择"
        @click="emit('clear-selection')"
      >
        <SignalIcon name="x" :size="13" />
      </button>
    </div>

    <el-table
      v-loading="loading"
      :data="scripts"
      row-key="id"
      :row-class-name="rowClassName"
      @row-click="handleRowClick"
    >
      <el-table-column width="40" class-name="select-col" label-class-name="select-col">
        <template #header>
          <el-checkbox
            :model-value="headerSelection === 'all'"
            :indeterminate="headerSelection === 'some'"
            :disabled="scripts.length === 0"
            aria-label="全选当前页脚本"
            @change="emit('toggle-all', Boolean($event))"
          />
        </template>
        <template #default="{ row }">
          <span class="select-wrap" @click.stop>
            <el-checkbox
              :model-value="isSelected(row.id)"
              :aria-label="`选择 ${row.name || row.id}`"
              @change="emit('toggle-row', row.id, Boolean($event))"
            />
          </span>
        </template>
      </el-table-column>

      <el-table-column label="名称" min-width="320">
        <template #default="{ row }">
          <div class="row-name-line">
            <span class="row-doc"><SignalIcon name="script" :size="13" /></span>
            <button type="button" class="cell-link row-name" @click.stop="emit('open-editor', row)">
              {{ row.name || row.id }}
            </button>
            <button
              v-if="row.origin_recording_id"
              type="button"
              class="row-origin"
              title="查看来源录制"
              aria-label="查看来源录制"
              @click.stop="openOrigin(row)"
            >
              <SignalIcon name="link" :size="12" />
            </button>
          </div>
          <div class="row-meta">
            <span>{{ scriptMetaText(row) }}</span>
            <span class="row-meta-sep">·</span>
            <StatusTag :tone="sourceMeta(row.source).tone">
              {{ sourceMeta(row.source).label }}
            </StatusTag>
          </div>
        </template>
      </el-table-column>

      <el-table-column label="最近运行" width="168">
        <template #default="{ row }">
          <button
            v-if="row.last_run"
            type="button"
            class="last-run"
            :title="lastRunTitle(row.last_run)"
            @click.stop="emit('open-run', row.last_run.id)"
          >
            <StatusTag :tone="runStatusMeta(row.last_run.status).tone">
              {{ runStatusMeta(row.last_run.status).label }}
            </StatusTag>
            <span class="row-time num">
              {{ formatRunTimestamp(row.last_run.started_at ?? row.last_run.created_at) }}
            </span>
          </button>
          <span v-else class="muted">尚未运行</span>
        </template>
      </el-table-column>

      <el-table-column width="112">
        <template #header>
          平均耗时
          <HelpTip
            text="按最近运行记录在本地取平均；没有可用耗时数据显示 —。后端暂未提供统计接口。"
          />
        </template>
        <template #default="{ row }">
          <span v-if="averageDurations[row.id]" class="num row-average">
            {{ formatDurationShort(averageDurations[row.id]) }}
          </span>
          <span v-else class="num dim">—</span>
        </template>
      </el-table-column>

      <el-table-column label="修改时间" width="120">
        <template #default="{ row }">
          <span class="num row-time" :title="formatDateTime(row.updated_at)">
            {{ formatShortDateTime(row.updated_at) }}
          </span>
        </template>
      </el-table-column>

      <el-table-column label="操作" width="112" align="right">
        <template #default="{ row }">
          <div class="row-actions" @click.stop>
            <button
              type="button"
              class="icon-btn row-action"
              title="运行（加入控制台队列）"
              aria-label="运行"
              @click="emit('run-script', row)"
            >
              <SignalIcon name="play" :size="14" />
            </button>
            <button
              type="button"
              class="icon-btn row-action"
              title="编辑"
              aria-label="编辑"
              @click="emit('open-editor', row)"
            >
              <SignalIcon name="code" :size="14" />
            </button>
            <el-dropdown
              trigger="click"
              @command="(command: string) => emit('row-command', command, row)"
            >
              <button type="button" class="icon-btn row-action" title="更多" aria-label="更多操作">
                <SignalIcon name="more" :size="14" />
              </button>
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item command="duplicate" :icon="CopyDocument">复制</el-dropdown-item>
                  <el-dropdown-item command="export" :icon="Download">导出</el-dropdown-item>
                  <el-dropdown-item command="copy-id" :icon="CopyDocument">
                    复制脚本 ID
                  </el-dropdown-item>
                  <el-dropdown-item v-if="row.origin_recording_id" command="origin">
                    查看来源录制
                  </el-dropdown-item>
                  <el-dropdown-item command="delete" :icon="Delete" divided>删除</el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
          </div>
        </template>
      </el-table-column>

      <template #empty>
        <EmptyState
          v-if="!loading"
          :icon="Document"
          :title="
            searchActive
              ? '没有匹配的脚本'
              : filterActive
                ? '当前页没有该来源的脚本'
                : trashCount > 0
                  ? '当前没有脚本'
                  : '还没有脚本'
          "
          :description="
            searchActive
              ? '搜索会查询全部脚本；可以换个关键词或清除搜索。'
              : filterActive
                ? '来源筛选只在当前页内生效；可以切换来源或翻页继续查找。'
                : trashCount > 0
                  ? `删除的脚本在回收站，可在 30 天内恢复（${trashCount} 个）。`
                  : '手动新建一个脚本，或从 JSON 文件导入。'
          "
        >
          <template #actions>
            <el-button v-if="searchActive || filterActive" size="small" @click="emit('clear-filters')">
              清除筛选
            </el-button>
            <template v-else>
              <el-button v-if="trashCount > 0" size="small" @click="emit('open-trash')">
                打开回收站（{{ trashCount }}）
              </el-button>
              <el-button size="small" type="primary" @click="emit('create')">新建脚本</el-button>
              <el-button size="small" @click="emit('import')">导入 JSON</el-button>
            </template>
          </template>
        </EmptyState>
      </template>
    </el-table>

    <div class="table-foot">
      <span>显示 {{ scripts.length }} / {{ total }} 个脚本</span>
      <el-pagination
        :current-page="page"
        :page-size="pageSize"
        :total="total"
        layout="prev, pager, next"
        size="small"
        background
        @update:current-page="handlePageChange"
      />
    </div>
  </div>
</template>

<style scoped>
.row-name-line {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.row-doc {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  flex: none;
  border-radius: 7px;
  background: var(--panel-3);
  color: var(--muted);
}

.row-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--ink);
  font-weight: 550;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.row-origin {
  display: inline-grid;
  place-items: center;
  width: 18px;
  height: 18px;
  flex: none;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--muted-2);
  cursor: pointer;
}

.row-origin:hover {
  background: var(--surface-3);
  color: var(--accent);
}

.row-meta {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 2px;
  overflow: hidden;
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 9.5px;
  line-height: 1.35;
  white-space: nowrap;
}

.row-meta > span:first-child {
  overflow: hidden;
  text-overflow: ellipsis;
}

.row-meta-sep {
  flex: none;
  color: var(--line-2);
}

.row-average {
  color: var(--muted);
}

.num {
  font-family: var(--mono);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.dim {
  color: var(--muted-2);
}

.row-time {
  overflow: hidden;
  color: var(--muted-2);
  font-size: 10.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.last-run {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.last-run:hover .row-time {
  color: var(--ink);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.row-actions {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
  opacity: 0;
  transition: opacity 160ms var(--ease-out, ease-out);
}

.row-actions:focus-within {
  opacity: 1;
}

.row-action {
  width: 26px;
  height: 26px;
}

:deep(.el-table__row:hover .row-actions),
:deep(.el-table__row:focus-within .row-actions) {
  opacity: 1;
}

:deep(.el-table__row) {
  cursor: pointer;
}

:deep(.select-col .cell) {
  padding-right: 0;
}

.select-wrap {
  display: inline-flex;
  align-items: center;
}

.batch-action {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--accent-ink);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
}

.batch-action:hover {
  border-color: var(--accent-line);
  background: var(--accent-soft);
}

.batch-action.danger {
  color: var(--red);
}

.batch-action.danger:hover {
  background: var(--red-soft);
}

.batch-action:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.batch-clear {
  width: 24px;
  height: 24px;
  color: var(--accent-ink);
}
</style>