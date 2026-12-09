<script setup lang="ts">
// 运行记录（脚本页第二个 tab）。布局、字号、行高、批量条、空态、分页刻意与「脚本」标签页同构：
// - 筛选（状态）在卡外的过滤行（由 ScriptsPage 持有并传入），卡内不再有第二条工具栏；
// - 两行格子：.cell-title（脚本名）+ .cell-meta（#运行号 · 脚本 ID），与脚本页命名行同字号；
// - 行尾操作用共享的 .row-actions（hover 出现），批量条用共享的 .batch-action；
// - 空态用同一个 EmptyState 组件。
import { Clock } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox, type TableInstance } from 'element-plus'
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'

import { describeApiError } from '@/api/client'
import { useBulkDeleteRuns, useDeleteRun, useRuns } from '@/api/runs'
import type { Run } from '@/types/api'
import {
  formatDateTime,
  formatShortDateTime,
  isActiveRunStatus,
  runDurationMs,
  runProgress,
  runProgressTone,
  runStatusMeta,
} from '@/lib/format'
import { notifyBulkDeleteResult } from '@/lib/bulk'
import { formatDurationShort } from '@/features/scripts/lib/scriptList'
import EmptyState from '@/components/EmptyState.vue'
import Notice from '@/components/Notice.vue'
import SignalIcon from '@/components/SignalIcon.vue'
import StatusTag from '@/components/StatusTag.vue'

const router = useRouter()
const PAGE_SIZE = 20

// 搜索框与状态筛选都在父级 ScriptsPage 的工具栏 / 过滤行里（与「脚本」标签页同一位置）。
const props = withDefaults(
  defineProps<{
    search?: string
    /** 运行状态筛选（'' = 全部）。 */
    status?: string
  }>(),
  { search: '', status: '' },
)

const page = ref(1)
const search = computed(() => props.search.trim().toLowerCase())

// 无搜索时服务端分页；有脚本/设备搜索时拉最近 100 条做客户端过滤（后端未提供搜索参数）。
const runsQuery = useRuns(
  computed(() =>
    search.value
      ? { status: props.status || undefined, limit: 100, offset: 0 }
      : {
          status: props.status || undefined,
          limit: PAGE_SIZE,
          offset: (page.value - 1) * PAGE_SIZE,
        },
  ),
  { refetchInterval: 5000 },
)
const deleteMutation = useDeleteRun()
const bulkDeleteMutation = useBulkDeleteRuns()
const runsTableRef = ref<TableInstance>()
const selectedRuns = ref<Run[]>([])

const runs = computed(() => runsQuery.data.value?.items ?? [])
const total = computed(() => runsQuery.data.value?.total ?? 0)

// 脚本 / 设备搜索是客户端过滤；分页只在过滤后的结果上切片。
const filteredRuns = computed(() => {
  const keyword = search.value
  if (!keyword) return runs.value
  return runs.value.filter((run) =>
    [run.script_name, run.script_id, run.device_serial]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(keyword)),
  )
})
const pagedRuns = computed(() =>
  search.value
    ? filteredRuns.value.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE)
    : runs.value,
)
const paginationTotal = computed(() => (search.value ? filteredRuns.value.length : total.value))
const emptyTitle = computed(() =>
  props.status || search.value ? '没有匹配的运行记录' : '还没有运行记录',
)
const emptyDescription = computed(() =>
  props.status || search.value
    ? '换个状态或清除搜索后再看；运行记录保留脚本快照，脚本修改后仍可回看。'
    : '去「脚本」标签选一个脚本发起运行，记录会出现在这里。',
)

watch(
  () => [search.value, props.status],
  () => {
    page.value = 1
    clearSelection()
  },
)

function canDeleteRun(run: Run): boolean {
  // stopping 可能是后端重启/线程丢失留下的僵尸；允许强制删除，运行中/暂停中仍禁止。
  return !['queued', 'running', 'paused'].includes(run.status)
}

function isSelectableRun(run: Run): boolean {
  return canDeleteRun(run)
}

function handleSelectionChange(rows: Run[]): void {
  selectedRuns.value = rows
}

function clearSelection(): void {
  runsTableRef.value?.clearSelection()
  selectedRuns.value = []
}

async function refreshRuns(): Promise<void> {
  clearSelection()
  await runsQuery.refetch()
}

defineExpose({ refresh: refreshRuns, clearSelection })

async function bulkDeleteRuns(): Promise<void> {
  const ids = selectedRuns.value.map((run) => run.id)
  if (ids.length === 0) return
  try {
    await ElMessageBox.confirm(
      `删除选中的 ${ids.length} 条运行？运行记录、步骤、事件与产物记录会一并删除；单条失败不会阻塞其他条。`,
      '批量删除运行',
      { type: 'warning', confirmButtonText: '删除选中', cancelButtonText: '取消' },
    )
  } catch {
    return
  }
  try {
    const result = await bulkDeleteMutation.mutateAsync(ids)
    notifyBulkDeleteResult(result, '运行')
    clearSelection()
    await runsQuery.refetch()
  } catch {
    // 全局错误提示
  }
}

function progressOf(run: Run) {
  // 与运行详情/控制台共用同一套 0-based step_index -> 已处理节点数换算。
  return runProgress(run)
}

function pushRun(run: Run): void {
  void router.push(`/runs/${run.id}`)
}

function onRowClick(row: Run, column?: { type?: string }): void {
  if (column?.type === 'selection') return
  pushRun(row)
}

async function removeRun(run: Run): Promise<void> {
  try {
    const stopping = run.status === 'stopping'
    await ElMessageBox.confirm(
      stopping
        ? `运行 #${run.id} 停在「停止中」，控制线程可能已丢失。强制删除运行记录、步骤、事件与产物？`
        : `删除运行 #${run.id}？运行记录、步骤、事件与产物记录会被删除。`,
      stopping ? '强制删除停止中的运行' : '删除运行',
      { type: 'warning', confirmButtonText: stopping ? '强制删除' : '删除', cancelButtonText: '取消' },
    )
  } catch {
    return
  }
  try {
    await deleteMutation.mutateAsync(run.id)
    ElMessage.success(`已删除运行 #${run.id}`)
    clearSelection()
  } catch {
    // 全局错误提示
  }
}
</script>

<template>
  <div class="run-history-panel">
    <Notice v-if="runsQuery.isError.value" severity="danger" title="运行记录加载失败">
      <div class="row wrap">
        <span>{{ describeApiError(runsQuery.error.value) }}</span>
        <el-button size="small" @click="refreshRuns">重试</el-button>
      </div>
    </Notice>

    <div class="card table-card">
      <div v-if="selectedRuns.length > 0" class="batch-bar">
        <SignalIcon name="check" :size="13" />
        <strong>已选择 {{ selectedRuns.length }} 项</strong>
        <span class="small">运行中 / 暂停中的运行不可删除</span>
        <span class="spacer" />
        <button
          class="batch-action danger"
          type="button"
          :disabled="bulkDeleteMutation.isPending.value"
          @click="bulkDeleteRuns"
        >
          <SignalIcon name="trash" :size="12" />删除
        </button>
        <button
          class="icon-btn batch-clear"
          type="button"
          title="取消选择"
          aria-label="取消选择"
          @click="clearSelection"
        >
          <SignalIcon name="x" :size="13" />
        </button>
      </div>

      <el-table
        ref="runsTableRef"
        v-loading="runsQuery.isLoading.value"
        :data="pagedRuns"
        row-key="id"
        @selection-change="handleSelectionChange"
        @row-click="onRowClick"
      >
        <el-table-column type="selection" width="40" :selectable="isSelectableRun" />
        <el-table-column label="脚本" min-width="260">
          <template #default="{ row }">
            <div class="cell-stack">
              <div class="cell-title">{{ row.script_name || row.script_id || '—' }}</div>
              <div class="cell-meta">
                <span>#{{ row.id }}</span>
                <span v-if="row.script_id">· {{ row.script_id }}</span>
              </div>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="设备" width="140">
          <template #default="{ row }">
            <span class="mono-muted">{{ row.device_serial || '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="100">
          <template #default="{ row }">
            <StatusTag :tone="runStatusMeta(row.status).tone">{{ runStatusMeta(row.status).label }}</StatusTag>
          </template>
        </el-table-column>
        <el-table-column label="进度" width="150">
          <template #default="{ row }">
            <div class="bar-row">
              <div class="progress" :class="runProgressTone(row.status)">
                <span :style="{ width: `${progressOf(row).percent}%` }" />
              </div>
              <span class="mono-muted">{{ progressOf(row).current }}/{{ progressOf(row).total }}</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="开始时间" width="130">
          <template #default="{ row }">
            <span class="mono-muted" :title="formatDateTime(row.started_at)">
              {{ formatShortDateTime(row.started_at) }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="耗时" width="96">
          <template #default="{ row }">
            <span class="mono-muted">{{ formatDurationShort(runDurationMs(row)) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="90" align="right">
          <template #default="{ row }">
            <div class="row-actions" @click.stop>
              <button
                type="button"
                class="icon-btn row-action"
                :title="isActiveRunStatus(row.status) ? '实时监控' : `查看运行 #${row.id}`"
                :aria-label="isActiveRunStatus(row.status) ? '实时监控' : '查看运行'"
                @click="pushRun(row)"
              >
                <SignalIcon name="eye" :size="14" />
              </button>
              <button
                type="button"
                class="icon-btn row-action"
                :disabled="!canDeleteRun(row)"
                :title="row.status === 'stopping' ? '强制删除停止中的运行' : '删除运行'"
                aria-label="删除运行"
                @click="removeRun(row)"
              >
                <SignalIcon name="trash" :size="14" />
              </button>
            </div>
          </template>
        </el-table-column>
        <template #empty>
          <EmptyState
            v-if="!runsQuery.isLoading.value"
            :icon="Clock"
            :title="emptyTitle"
            :description="emptyDescription"
          />
        </template>
      </el-table>

      <div class="table-foot">
        <span>
          显示 {{ pagedRuns.length }} / {{ paginationTotal }} 条运行
          <template v-if="search || status">
            <span class="hint"> · 已按{{ status ? '状态' : '' }}{{ status && search ? ' / ' : '' }}{{ search ? '搜索' : '' }}筛选</span>
          </template>
        </span>
        <el-pagination
          v-model:current-page="page"
          :page-size="PAGE_SIZE"
          :total="paginationTotal"
          layout="prev, pager, next"
          size="small"
          background
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.run-history-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

/* 进度列：所有行进度条等宽，计数固定宽度右对齐（不同步数不会让条长短不一）。 */
.bar-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.bar-row .progress {
  flex: 1;
  min-width: 60px;
}

.bar-row .mono-muted {
  flex: none;
  width: 42px;
  text-align: right;
}

:deep(.el-table__row) {
  cursor: pointer;
}
</style>
