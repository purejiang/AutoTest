<script setup lang="ts">
// 录制草稿列表：页头 + 筛选/分页（沿用现有 API）+ 行状态（录制中/草稿/已生成脚本）+ 时长/事件数。
import { computed, ref, watch } from 'vue'
import { ElMessage, ElMessageBox, type TableInstance } from 'element-plus'
import { useRoute, useRouter } from 'vue-router'

import { describeApiError } from '@/api/client'
import { useBulkDeleteRecordings, useDeleteRecording, useRecordings } from '@/api/recordings'
import type { Recording, RecordingMode, RecordingStatus } from '@/types/api'
import {
  formatShortDateTime,
  recordingModeMeta,
} from '@/lib/format'
import { notifyBulkDeleteResult } from '@/lib/bulk'
import Notice from '@/components/Notice.vue'
import SignalIcon from '@/components/SignalIcon.vue'
import StatusTag from '@/components/StatusTag.vue'
import CreateRecordingDialog from './CreateRecordingDialog.vue'
import { parseRecordingVideoMeta } from './lib/recordingVideo'
import { recordingDurationText, recordingRowState } from './lib/recordingState'

type ModeFilter = 'all' | RecordingMode
type StatusFilter = 'all' | RecordingStatus

const router = useRouter()
const route = useRoute()
const page = ref(1)
const PAGE_SIZE = 20

const modeFilter = ref<ModeFilter>('all')
const statusFilter = ref<StatusFilter>('all')

// 模式 / 状态都下推到后端，分页按接口 total 做服务端 offset。
const listParams = computed(() => ({
  status: statusFilter.value === 'all' ? undefined : statusFilter.value,
  mode: modeFilter.value === 'all' ? undefined : modeFilter.value,
  limit: PAGE_SIZE,
  offset: (page.value - 1) * PAGE_SIZE,
}))
const recordingsQuery = useRecordings(listParams, { refetchInterval: 5000 })
const deleteMutation = useDeleteRecording()
const bulkDeleteMutation = useBulkDeleteRecordings()
const createOpen = ref(false)
const recordingsTableRef = ref<TableInstance>()
const selectedRecordings = ref<Recording[]>([])

const recordings = computed(() => recordingsQuery.data.value?.items ?? [])
/** 接口 total（带当前筛选），不要用 items.length 当数量。 */
const total = computed(() => recordingsQuery.data.value?.total ?? 0)
const pageCount = computed(() => Math.max(1, Math.ceil(total.value / PAGE_SIZE)))
const paged = computed(() => recordings.value)
const hasActiveFilter = computed(() => statusFilter.value !== 'all' || modeFilter.value !== 'all')
const emptyDescription = computed(() => {
  if (statusFilter.value !== 'all') return '没有匹配当前筛选的录制草稿，调整筛选条件。'
  if (modeFilter.value === 'physical') return '还没有真机录制，使用上方「新建真机录制」开始。'
  if (modeFilter.value === 'web') return '还没有镜像录制，使用上方「去控制台录制」开始。'
  return '还没有录制草稿，使用上方「新建真机录制」或「去控制台录制」开始。'
})

function videoStatusOf(recording: Recording): { text: string; tone: 'green' | 'gray' | 'amber' | 'red' } | null {
  const meta = parseRecordingVideoMeta(recording)
  if (!meta) return null
  if (meta.segments.length > 0) {
    return meta.status === 'partial'
      ? { text: '部分可回放', tone: 'amber' }
      : { text: '可回放', tone: 'green' }
  }
  switch (meta.status) {
    case 'recording':
      return { text: '录屏中', tone: 'green' }
    case 'paused':
      return { text: '录屏暂停', tone: 'amber' }
    case 'failed':
      return { text: '录屏失败', tone: 'red' }
    case 'skipped':
      return { text: '无 screenrecord', tone: 'amber' }
    case 'disabled':
      return { text: '未录屏', tone: 'gray' }
    case 'deleted':
      return { text: '已删除', tone: 'gray' }
    case 'disk_full':
      return { text: '磁盘满', tone: 'amber' }
    case 'capped':
      return { text: '达上限', tone: 'amber' }
    default:
      return { text: '准备中', tone: 'gray' }
  }
}

function isSelectableRecording(recording: Recording): boolean {
  return recording.status === 'stopped'
}

function handleSelectionChange(rows: Recording[]): void {
  selectedRecordings.value = rows
}

function clearSelection(): void {
  recordingsTableRef.value?.clearSelection()
  selectedRecordings.value = []
}

async function refreshRecordings(): Promise<void> {
  clearSelection()
  await recordingsQuery.refetch()
}

function goConsoleRecord(): void {
  void router.push({ path: '/console', query: { tab: 'manual', manual: 'record' } })
}

function openRecording(recording: Recording): void {
  void router.push(`/recorder/${recording.id}`)
}

async function bulkDeleteRecordings(): Promise<void> {
  const ids = selectedRecordings.value.map((recording) => recording.id)
  if (ids.length === 0) return
  try {
    await ElMessageBox.confirm(
      `删除选中的 ${ids.length} 条录制？录制事件会一并删除；单条失败不会阻塞其他条。`,
      '批量删除录制',
      { type: 'warning', confirmButtonText: '删除选中', cancelButtonText: '取消' },
    )
  } catch {
    return
  }
  try {
    const result = await bulkDeleteMutation.mutateAsync(ids)
    notifyBulkDeleteResult(result, '录制')
    clearSelection()
    await recordingsQuery.refetch()
  } catch {
    // 全局错误提示
  }
}

watch([modeFilter, statusFilter], () => {
  page.value = 1
  clearSelection()
})

watch(page, () => clearSelection())

watch(pageCount, (maxPage) => {
  if (page.value > maxPage) page.value = maxPage
})

function onCreated(recording: Recording): void {
  void router.push(`/recorder/${recording.id}`)
}

function openPhysicalFromQuery(): void {
  if (route.query.new !== 'physical') return
  createOpen.value = true
  const nextQuery = { ...route.query }
  delete nextQuery.new
  void router.replace({ path: route.path, query: nextQuery })
}

watch(() => route.query.new, () => openPhysicalFromQuery(), { immediate: true })

async function remove(recording: Recording): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `删除录制「${recording.name || recording.id}」？录制事件会一并删除。`,
      '删除录制',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
    )
  } catch {
    return
  }
  try {
    await deleteMutation.mutateAsync(recording.id)
    ElMessage.success('录制已删除')
    clearSelection()
    await recordingsQuery.refetch()
  } catch {
    // 全局错误提示
  }
}
</script>

<template>
  <div class="page recorder-page">
    <h1 class="visually-hidden">录制草稿</h1>

    <div class="recorder-head">
      <div class="recorder-head-main">
        <div class="recorder-title">
          <span class="recorder-title-label">录制</span>
          <span class="count-pill">{{ total }}</span>
          <span class="recorder-sub">镜像 / 真机录制草稿</span>
        </div>
        <div class="recorder-subline hint">
          录制中的条目直接进入会话页；停止后可查看事件、回放录屏并转成脚本。
        </div>
      </div>
      <div class="recorder-actions">
        <el-button size="small" @click="goConsoleRecord">
          <SignalIcon name="record" :size="13" />
          去控制台录制
        </el-button>
        <el-button size="small" type="primary" @click="createOpen = true">
          <SignalIcon name="plus" :size="13" />
          新建真机录制
        </el-button>
      </div>
    </div>

    <div class="recorder-hintbar">
      <SignalIcon name="clock" :size="13" />
      <span class="hint">
        列表只列「操作录制」；勾选「同时录屏」的视频随录制保存并在详情回放。控制台里浏览器手动录制的视频仍是临时的，
        <strong>刷新页面即丢失</strong>。
      </span>
    </div>

    <Notice v-if="recordingsQuery.isError.value" severity="danger" title="录制列表加载失败">
      <div class="row wrap">
        <span>{{ describeApiError(recordingsQuery.error.value) }}</span>
        <el-button size="small" @click="refreshRecordings">重试</el-button>
      </div>
    </Notice>

    <div class="card recorder-panel">
      <div class="recorder-toolbar">
        <SignalIcon name="filter" :size="13" class="toolbar-ic" />
        <el-select v-model="modeFilter" size="small" style="width: 132px" aria-label="按录制模式筛选">
          <el-option label="全部模式" value="all" />
          <el-option label="镜像录制" value="web" />
          <el-option label="真机录制" value="physical" />
        </el-select>
        <el-select v-model="statusFilter" size="small" style="width: 132px" aria-label="按状态筛选">
          <el-option label="全部状态" value="all" />
          <el-option label="录制中" value="recording" />
          <el-option label="已暂停" value="paused" />
          <el-option label="已停止" value="stopped" />
        </el-select>
        <span v-if="hasActiveFilter" class="hint">筛选后共 {{ total }} 条</span>
        <span class="spacer" />
        <el-button size="small" text @click="refreshRecordings">
          <SignalIcon name="refresh" :size="13" />
          刷新
        </el-button>
      </div>

      <div v-if="selectedRecordings.length > 0" class="batch-bar">
        <strong>已选 {{ selectedRecordings.length }} 条</strong>
        <span class="small">录制中 / 暂停中的录制不可删除</span>
        <span class="spacer" />
        <el-button
          size="small"
          type="danger"
          :loading="bulkDeleteMutation.isPending.value"
          @click="bulkDeleteRecordings"
        >
          删除选中
        </el-button>
        <el-button size="small" @click="clearSelection">取消</el-button>
      </div>

      <el-table
        ref="recordingsTableRef"
        v-loading="recordingsQuery.isLoading.value"
        :data="paged"
        row-key="id"
        class="recorder-table"
        @selection-change="handleSelectionChange"
        @row-dblclick="openRecording"
      >
        <el-table-column type="selection" width="36" :selectable="isSelectableRecording" />
        <el-table-column label="名称 / ID" min-width="200">
          <template #default="{ row }">
            <button type="button" class="cell-link" @click="openRecording(row)">
              {{ row.name || row.id }}
            </button>
            <div class="cell-sub mono">{{ row.id }}</div>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="104">
          <template #default="{ row }">
            <StatusTag :tone="recordingRowState(row).tone" dot>
              {{ recordingRowState(row).label }}
            </StatusTag>
          </template>
        </el-table-column>
        <el-table-column label="模式" width="88">
          <template #default="{ row }">
            <span class="small muted">{{ recordingModeMeta(row.mode).label }}</span>
          </template>
        </el-table-column>
        <el-table-column label="设备" width="130">
          <template #default="{ row }">
            <span class="code-text small device-text" :title="row.serial || '—'">{{ row.serial || '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="时长" width="80">
          <template #default="{ row }">
            <span class="mono small">{{ recordingDurationText(row) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="事件" width="64">
          <template #default="{ row }">
            <span class="mono small">{{ row.event_count ?? 0 }}</span>
          </template>
        </el-table-column>
        <el-table-column label="视频" width="118">
          <template #default="{ row }">
            <StatusTag v-if="videoStatusOf(row)" :tone="videoStatusOf(row)!.tone">
              {{ videoStatusOf(row)!.text }}
            </StatusTag>
            <span v-else class="muted small">—</span>
          </template>
        </el-table-column>
        <el-table-column label="开始时间" width="110">
          <template #default="{ row }">
            <span class="small muted mono">{{ formatShortDateTime(row.started_at) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="关联脚本" min-width="150">
          <template #default="{ row }">
            <button
              v-if="row.script_id"
              type="button"
              class="cell-link script-link"
              @click="router.push(`/scripts/${row.script_id}`)"
            >
              {{ row.script_name || row.script_id }}
            </button>
            <span v-else class="muted small">尚未生成</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="112" align="right">
          <template #default="{ row }">
            <div class="actions-cell">
              <el-button link type="primary" @click="openRecording(row)">查看</el-button>
              <el-button
                link
                type="danger"
                title="删除录制"
                :disabled="row.status === 'recording' || row.status === 'paused'"
                @click="remove(row)"
              >
                删除
              </el-button>
            </div>
          </template>
        </el-table-column>
        <template #empty>
          <el-empty :description="emptyDescription" :image-size="72" />
        </template>
      </el-table>

      <div class="table-foot">
        <span>共 {{ total }} 条录制</span>
        <el-pagination
          v-model:current-page="page"
          :page-size="PAGE_SIZE"
          :total="total"
          layout="prev, pager, next"
          size="small"
          background
        />
      </div>
    </div>

    <CreateRecordingDialog :open="createOpen" mode="physical" @close="createOpen = false" @created="onCreated" />
  </div>
</template>

<style scoped>
.recorder-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.recorder-head-main {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}

.recorder-title {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}

.recorder-title-label {
  color: var(--ink);
  font-size: 15px;
  font-weight: 650;
  letter-spacing: 0.1px;
}

.recorder-sub {
  color: var(--muted);
  font-size: 11px;
}

.recorder-subline {
  max-width: 760px;
}

.recorder-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}

.recorder-hintbar {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 7px 10px;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--panel);
  color: var(--muted);
}

.recorder-hintbar .signal-ic {
  margin-top: 1px;
  color: var(--muted-2);
}

.recorder-hintbar .hint strong {
  color: var(--ink);
  font-weight: 600;
}

.recorder-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 7px 10px;
  border-bottom: 1px solid var(--line);
}

.recorder-toolbar .toolbar-ic {
  color: var(--muted-2);
}

.recorder-toolbar .spacer {
  flex: 1;
}

.recorder-toolbar .hint {
  font-size: 10.5px;
}

.device-text {
  white-space: nowrap;
}

.script-link {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
}

.actions-cell {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
}

.recorder-panel {
  overflow: hidden;
}

.recorder-table :deep(.el-table__row) {
  cursor: pointer;
}

.el-button :deep(.signal-ic) {
  margin-right: 4px;
  vertical-align: -2px;
}

@media (max-width: 900px) {
  .recorder-head {
    align-items: flex-start;
  }

  .recorder-actions {
    width: 100%;
    justify-content: flex-end;
  }
}
</style>