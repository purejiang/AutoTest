<script setup lang="ts">
// 脚本列表表格 + 批量条 + 分页（受控子组件）。
// 多选状态、筛选、排序/分页由父级 ScriptsPage 持有；本组件只展示与发事件。
import { computed } from 'vue'
import { CopyDocument, Delete, Document, Download, FolderOpened, Lock, Unlock } from '@element-plus/icons-vue'

import { formatDateTime, formatShortDateTime, runStatusMeta, sourceMeta } from '@/lib/format'
import type { Project, Script } from '@/types/api'
import EmptyState from '@/components/EmptyState.vue'
import HelpTip from '@/components/HelpTip.vue'
import ProjectChip from '@/components/ProjectChip.vue'
import SignalIcon from '@/components/SignalIcon.vue'
import StatusTag from '@/components/StatusTag.vue'

import { formatDurationShort, formatRunTimestamp, scriptMetaText } from './lib/scriptList'
import { disabledHint, effectiveProjectId } from './lib/projects'

const props = defineProps<{
  /** 当前页 + 来源筛选后的行。 */
  scripts: Script[]
  /** 项目注册表（行内项目 tag 的名称 / 颜色）。 */
  projects: Project[]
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
  /** 归属 / 启停批量操作进行中（按钮置灰）。 */
  metadataPending?: boolean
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
  'batch-move': []
  'batch-disable': []
  'batch-enable': []
  'clear-selection': []
  create: []
  import: []
  'clear-filters': []
  'open-trash': []
}>()

const selectedSet = computed(() => new Set(props.selectedIds))
const knownProjectIds = computed(() => new Set(props.projects.map((project) => project.id)))
const projectById = computed(() => new Map(props.projects.map((project) => [project.id, project])))
/** 选中项里有几个已禁用 / 未禁用（决定批量条「禁用 / 启用」是否可点）。 */
const selectedDisabledCount = computed(
  () => props.scripts.filter((script) => script.enabled === false && selectedSet.value.has(script.id)).length,
)
const selectedEnabledCount = computed(
  () => props.scripts.filter((script) => script.enabled !== false && selectedSet.value.has(script.id)).length,
)

function projectOf(script: Script): Project | null {
  const id = effectiveProjectId(script, knownProjectIds.value)
  return id ? (projectById.value.get(id) ?? null) : null
}

function isDisabled(script: Script): boolean {
  return script.enabled === false
}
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
  return [isSelected(row.id) ? 'is-selected' : '', isDisabled(row) ? 'is-disabled' : '']
    .filter(Boolean)
    .join(' ')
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
        class="batch-action"
        type="button"
        :disabled="metadataPending"
        title="移动到项目"
        @click="emit('batch-move')"
      >
        <el-icon><FolderOpened /></el-icon>移动到项目
      </button>
      <button
        class="batch-action"
        type="button"
        :disabled="metadataPending || selectedEnabledCount === 0"
        :title="selectedEnabledCount === 0 ? '选中的脚本都已禁用' : '禁用后不能运行，也不会出现在选择器里'"
        @click="emit('batch-disable')"
      >
        <el-icon><Lock /></el-icon>禁用{{ selectedEnabledCount > 0 ? ` ${selectedEnabledCount}` : '' }}
      </button>
      <button
        class="batch-action"
        type="button"
        :disabled="metadataPending || selectedDisabledCount === 0"
        :title="selectedDisabledCount === 0 ? '选中的脚本没有已禁用的' : '重新允许运行'"
        @click="emit('batch-enable')"
      >
        <el-icon><Unlock /></el-icon>启用{{ selectedDisabledCount > 0 ? ` ${selectedDisabledCount}` : '' }}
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
          <!-- 两行格子：图标单独一列，名称与 meta 同一列左对齐（meta 不再顶到格子左边缘）。 -->
          <div class="row-main">
            <span class="row-doc"><SignalIcon name="script" :size="13" /></span>
            <div class="row-body">
              <div class="row-name-line">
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
                <span class="row-stats">{{ scriptMetaText(row) }}</span>
                <ProjectChip v-if="projectOf(row)" :name="projectOf(row)!.name" />
                <StatusTag :tone="sourceMeta(row.source).tone">
                  {{ sourceMeta(row.source).label }}
                </StatusTag>
                <StatusTag
                  v-if="isDisabled(row)"
                  tone="gray"
                  class="row-disabled-tag"
                  :title="disabledHint(row)"
                >
                  已禁用
                </StatusTag>
              </div>
            </div>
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
              :title="isDisabled(row) ? disabledHint(row) : '运行（加入控制台队列）'"
              aria-label="运行"
              :disabled="isDisabled(row)"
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
                  <el-dropdown-item command="move" :icon="FolderOpened">移动到项目…</el-dropdown-item>
                  <el-dropdown-item v-if="!isDisabled(row)" command="disable" :icon="Lock">
                    禁用
                  </el-dropdown-item>
                  <el-dropdown-item v-else command="enable" :icon="Unlock">启用</el-dropdown-item>
                  <el-dropdown-item command="duplicate" :icon="CopyDocument" divided>复制</el-dropdown-item>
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
                ? '当前筛选下没有脚本'
                : trashCount > 0
                  ? '当前没有脚本'
                  : '还没有脚本'
          "
          :description="
            searchActive
              ? '搜索会查询全部脚本；可以换个关键词或清除搜索。'
              : filterActive
                ? '换个运行结果或来源筛选，或清除筛选后再看。'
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
/* 名称格：图标列 + 内容列。meta 与名称左对齐，不再顶到格子边缘；
   上下留 9px 内边距，两行内容不贴表格横线（单元格本身是 height:48 + padding:0）。 */
.row-main {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  padding: 9px 0;
}

/* 设置 → 通用 → 紧凑表格：两行格子跟着收紧，否则紧凑模式对脚本列表不起作用。 */
:global(html.compact-table) .row-main {
  padding: 6px 0;
}

:global(html.compact-table) .row-body {
  gap: 3px;
}

.row-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.row-name-line {
  display: flex;
  align-items: center;
  gap: 6px;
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
  min-width: 0;
  max-width: 100%;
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

/* meta 行：文字统计用 mono、chip 之间只用间距（不再插「·」，
   否则圆点会和 chip 边缘挤在一起）。 */
.row-meta {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  overflow: hidden;
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 9.5px;
  line-height: 1.35;
  white-space: nowrap;
}

.row-meta .tag,
.row-meta .project-chip {
  flex: none;
}

.row-stats {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 已禁用的行：名称 / meta 灰化（勾选框、操作列保持可用，便于重新启用）。 */
:deep(.el-table__row.is-disabled) .row-name,
:deep(.el-table__row.is-disabled) .row-meta,
:deep(.el-table__row.is-disabled) .last-run {
  opacity: 0.55;
}

.row-disabled-tag {
  cursor: help;
}

.batch-action .el-icon {
  font-size: 12px;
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