<script setup lang="ts">
// 设置 → 数据与危险区：数据位置、保留策略、存储统计（科目 + 占比）、清理中心（多选一键清理）。
// 清理统一走 POST /api/maintenance/cleanup-selected（dry_run 预览 / 真清理），
// 高风险操作（清除全部运行记录、恢复默认设置）保持独立二次确认。
import { ElMessage, ElMessageBox } from 'element-plus'
import { computed, ref, watch } from 'vue'

import { describeApiError } from '@/api/client'
import {
  fetchRunIds,
  useBulkDeleteRunsForMaintenance,
  useCleanupSelected,
  useHealth,
  useMaintenanceStats,
  type CleanupItemId,
  type CleanupSelectedResult,
} from '@/api/settings'
import { copyText } from '@/lib/clipboard'
import { formatBytes, formatDateTime } from '@/lib/format'
import Notice from '@/components/Notice.vue'
import SignalIcon from '@/components/SignalIcon.vue'
import StatusTag from '@/components/StatusTag.vue'

import PrefRow from '../PrefRow.vue'
import SettingField from '../SettingField.vue'
import SettingsSection from '../SettingsSection.vue'
import {
  buildStorageBreakdown,
  cleanupConfirmText,
  CLEANUP_ITEMS,
  describeCleanupResult,
  estimateNote,
  estimateOf,
  summarizeSelection,
  type CleanupRisk,
} from '../lib/cleanupPlan'
import { useSettingsDraftContext } from '../useSettingsDraft'

const {
  values,
  entriesFor,
  sourceOf,
  configFile,
  setValue,
  deleteOverride,
  resetSettings,
  resetPending,
} = useSettingsDraftContext()

const healthQuery = useHealth()
const health = healthQuery.data
const statsQuery = useMaintenanceStats()
const stats = statsQuery.data
const cleanupSelected = useCleanupSelected()
const bulkDeleteMutation = useBulkDeleteRunsForMaintenance()

// 过期清理的保留天数：默认跟随已保存设置，可在清理中心临时调整。
const retentionDays = ref<number | undefined>(undefined)
watch(
  () => stats.value,
  (data) => {
    if (data) retentionDays.value = data.retention_days
  },
  { immediate: true },
)

const breakdown = computed(() => (stats.value ? buildStorageBreakdown(stats.value) : null))
// 一条 100% 分段条代替每行一条进度条：一眼看出谁占大头。
const barSegments = computed(() =>
  (breakdown.value?.rows ?? []).filter((row) => row.size > 0),
)
const barAria = computed(() => {
  const data = breakdown.value
  if (!data || data.total === 0) return '暂无磁盘占用数据'
  return data.rows.map((row) => `${row.label} ${row.percent.toFixed(1)}%`).join('，')
})

// ---- 清理中心：多选科目 ----
const selectedItems = ref<CleanupItemId[]>([])
const summary = computed(() => summarizeSelection(selectedItems.value, stats.value))
const allSelected = computed(() => selectedItems.value.length === CLEANUP_ITEMS.length)
const previewPending = ref(false)
const runPending = ref(false)
const cleanupResult = ref<CleanupSelectedResult | null>(null)
const resultRows = computed(() => (cleanupResult.value ? describeCleanupResult(cleanupResult.value) : []))
const failedRows = computed(() => resultRows.value.filter((row) => !row.ok))
const resultHeadline = computed(() => {
  const result = cleanupResult.value
  if (!result) return ''
  return result.dry_run
    ? `预览结果 · 预计释放 ${formatBytes(result.freed_bytes)}（未删除任何数据）`
    : `清理完成 · 已释放 ${formatBytes(result.freed_bytes)}`
})

function isSelected(id: CleanupItemId): boolean {
  return selectedItems.value.includes(id)
}

function toggleItem(id: CleanupItemId, checked: boolean): void {
  selectedItems.value = checked
    ? [...new Set([...selectedItems.value, id])]
    : selectedItems.value.filter((item) => item !== id)
}

function toggleAll(): void {
  selectedItems.value = allSelected.value ? [] : CLEANUP_ITEMS.map((item) => item.id)
}

function riskTone(risk: CleanupRisk): 'green' | 'amber' | 'red' {
  if (risk === 'danger') return 'red'
  if (risk === 'caution') return 'amber'
  return 'green'
}

function clearResult(): void {
  cleanupResult.value = null
}

async function runSelected(dryRun: boolean): Promise<void> {
  if (selectedItems.value.length === 0) {
    ElMessage.info('先选择要清理的科目')
    return
  }
  if (!dryRun) {
    try {
      await ElMessageBox.confirm(cleanupConfirmText(selectedItems.value, stats.value), '清理选中项', {
        type: 'warning',
        confirmButtonText: '清理',
        cancelButtonText: '取消',
      })
    } catch {
      return
    }
  }
  const pending = dryRun ? previewPending : runPending
  pending.value = true
  try {
    const result = await cleanupSelected.mutateAsync({
      items: [...selectedItems.value],
      retention_days: retentionDays.value,
      dry_run: dryRun,
    })
    cleanupResult.value = result
    if (dryRun) {
      ElMessage.success(`预览完成：预计释放 ${formatBytes(result.freed_bytes)}（未删除任何数据）`)
    } else {
      ElMessage.success(`清理完成：释放 ${formatBytes(result.freed_bytes)}`)
      await statsQuery.refetch()
    }
  } catch (error) {
    ElMessage.error(describeApiError(error))
  } finally {
    pending.value = false
  }
}

async function copyPath(path: string | null | undefined): Promise<void> {
  if (!path) return
  const ok = await copyText(path)
  if (ok) ElMessage.success('路径已复制')
  else ElMessage.warning('复制失败，请手动选择路径')
}

// ---- 清除全部运行记录（独立高风险）：分页取终态运行，再复用 POST /runs/bulk-delete（≤200/次）。
const TERMINAL_RUN_STATUSES: ReadonlySet<string> = new Set([
  'succeeded',
  'partial',
  'failed',
  'aborted',
  'stopped',
  'interrupted',
])
const RUN_PAGE_SIZE = 200
const RUN_PAGE_LIMIT = 50

const clearingRuns = ref(false)

async function fetchTerminalRunIds(): Promise<{ ids: number[]; truncated: boolean }> {
  const ids: number[] = []
  let truncated = false
  for (let page = 0; page < RUN_PAGE_LIMIT; page += 1) {
    const data = await fetchRunIds({ limit: RUN_PAGE_SIZE, offset: page * RUN_PAGE_SIZE })
    const items = data.items ?? []
    for (const item of items) {
      if (TERMINAL_RUN_STATUSES.has(item.status)) ids.push(item.id)
    }
    if (items.length < RUN_PAGE_SIZE) return { ids, truncated }
    if (page === RUN_PAGE_LIMIT - 1) truncated = true
  }
  return { ids, truncated }
}

async function clearAllRuns(): Promise<void> {
  if (clearingRuns.value) return
  clearingRuns.value = true
  try {
    const { ids, truncated } = await fetchTerminalRunIds()
    if (truncated) {
      ElMessage.warning('运行记录超过 1 万条，请先用「过期运行与产物」按保留天数清理，再重试')
      return
    }
    if (ids.length === 0) {
      ElMessage.info('没有可删除的已结束运行')
      return
    }
    try {
      await ElMessageBox.confirm(
        `将永久删除 ${ids.length} 条已结束运行及其截图 / 录屏 / 日志 / 报告；脚本与设置不受影响，进行中的运行不会被删除。此操作不可撤销。`,
        '清除全部运行记录',
        { type: 'warning', confirmButtonText: `删除 ${ids.length} 条`, cancelButtonText: '取消' },
      )
    } catch {
      return
    }
    let deleted = 0
    const failures: string[] = []
    for (let index = 0; index < ids.length; index += 200) {
      const result = await bulkDeleteMutation.mutateAsync(ids.slice(index, index + 200))
      deleted += result.deleted ?? 0
      for (const item of result.failed ?? []) failures.push(item.message ?? `#${item.id}`)
    }
    await statsQuery.refetch()
    if (failures.length > 0) {
      ElMessage.warning(`已删除 ${deleted} 条；${failures.length} 条失败（可能仍在运行）`)
    } else {
      ElMessage.success(`已删除 ${deleted} 条运行记录`)
    }
  } catch (error) {
    ElMessage.error(describeApiError(error))
  } finally {
    clearingRuns.value = false
  }
}
</script>

<template>
  <div class="settings-pane">
    <SettingsSection title="位置" desc="脚本、运行产物与配置的存放位置；配置与脚本是普通文件，可直接备份。">
      <PrefRow label="数据目录" hint="运行记录、截图 / 录屏 / 日志产物与 SQLite 数据库。">
        <span class="settings-value">{{ health?.data_dir ?? '—' }}</span>
        <button
          type="button"
          class="kv-copy"
          title="复制数据目录"
          aria-label="复制数据目录"
          @click="copyPath(health?.data_dir)"
        >
          <SignalIcon name="copy" :size="12" />
        </button>
      </PrefRow>

      <PrefRow label="脚本目录" hint="JSON 脚本与子脚本。">
        <span class="settings-value">{{ health?.scripts_dir ?? '—' }}</span>
        <button
          type="button"
          class="kv-copy"
          title="复制脚本目录"
          aria-label="复制脚本目录"
          @click="copyPath(health?.scripts_dir)"
        >
          <SignalIcon name="copy" :size="12" />
        </button>
      </PrefRow>

      <PrefRow label="配置文件" hint="设置覆盖值写在这里；数据目录是启动项，改后需重启。">
        <span class="settings-value">{{ configFile || '—' }}</span>
        <button
          type="button"
          class="kv-copy"
          title="复制配置文件路径"
          aria-label="复制配置文件路径"
          @click="copyPath(configFile)"
        >
          <SignalIcon name="copy" :size="12" />
        </button>
      </PrefRow>

      <div class="settings-note">
        运行记录在 <RouterLink class="settings-inline-link" to="/scripts?tab=runs">运行记录</RouterLink>
        查看，截图 / 录屏 / 日志 / 报告在运行详情的产物区查看。
      </div>
    </SettingsSection>

    <SettingsSection title="保留策略" desc="运行记录与产物的保留天数、报告体积上限。">
      <SettingField
        v-for="entry in entriesFor('storage')"
        :key="entry.key"
        :entry="entry"
        :model-value="values[entry.key]"
        :source="sourceOf(entry)"
        :readonly="entry.layer === 'bootstrap'"
        :config-file="configFile"
        @update:model-value="setValue(entry.key, $event)"
        @clear="deleteOverride(entry)"
      />
    </SettingsSection>

    <!-- ============================================================ 存储统计（科目 + 占比） -->
    <SettingsSection
      title="存储统计"
      desc="按科目统计实际占用；占比相对「数据目录 + 脚本目录」。"
    >
      <template #actions>
        <el-button size="small" :loading="statsQuery.isFetching.value" @click="statsQuery.refetch()">
          <SignalIcon name="refresh" :size="12" />
          刷新统计
        </el-button>
      </template>

      <el-skeleton v-if="statsQuery.isLoading.value" :rows="3" animated />
      <Notice v-else-if="statsQuery.isError.value" severity="warning" title="统计加载失败">
        {{ describeApiError(statsQuery.error.value) }}
      </Notice>
      <template v-else-if="stats && breakdown">
        <div class="storage-top">
          <div class="storage-total">
            <span class="storage-total-label">总占用</span>
            <strong class="storage-total-value">{{ formatBytes(breakdown.total) }}</strong>
            <span v-if="stats.db_free_bytes" class="storage-total-hint">
              · 可回收 {{ formatBytes(stats.db_free_bytes) }}
            </span>
          </div>
          <div class="storage-bar" role="img" :aria-label="barAria">
            <span
              v-for="segment in barSegments"
              :key="segment.id"
              :class="['storage-seg', `seg-${segment.id}`]"
              :style="{ width: `${segment.percent}%` }"
              :title="`${segment.label} · ${formatBytes(segment.size)} · ${segment.percent.toFixed(1)}%`"
            />
            <span v-if="barSegments.length === 0" class="storage-bar-empty">暂无占用</span>
          </div>
        </div>

        <div class="storage-legend">
          <div
            v-for="row in breakdown.rows"
            :key="row.id"
            class="storage-legend-item"
            :title="row.note ?? undefined"
          >
            <span :class="['storage-dot', `seg-${row.id}`]" aria-hidden="true" />
            <span class="storage-legend-label">{{ row.label }}</span>
            <em v-if="row.note" class="storage-legend-note">{{ row.note }}</em>
            <strong class="storage-legend-size">{{ formatBytes(row.size) }}</strong>
            <span class="storage-legend-percent">{{ row.percent.toFixed(1) }}%</span>
          </div>
        </div>

        <div class="storage-meta">
          <span>运行记录 {{ stats.runs }}</span>
          <span>产物 {{ stats.artifacts }}</span>
          <span>最早记录 {{ formatDateTime(stats.oldest_run_at) }}</span>
          <span>保留 {{ stats.retention_days }} 天</span>
        </div>
      </template>
    </SettingsSection>

    <!-- ============================================================ 清理中心（多选一键） -->
    <SettingsSection
      title="清理中心"
      desc="勾选科目 → 预览 → 一键清理；单项失败不影响其他项。"
      tone="danger"
    >
      <template #actions>
        <el-button size="small" text @click="toggleAll">
          {{ allSelected ? '清空选择' : '全选' }}
        </el-button>
      </template>

      <div class="cleanup-chips">
        <button
          v-for="item in CLEANUP_ITEMS"
          :key="item.id"
          type="button"
          :class="['cleanup-chip', `risk-${item.risk}`, { selected: isSelected(item.id) }]"
          :aria-pressed="isSelected(item.id)"
          :title="`${item.label}：${item.desc}（${item.riskLabel}）`"
          @click="toggleItem(item.id, !isSelected(item.id))"
        >
          <span class="cleanup-check" aria-hidden="true">
            <SignalIcon v-if="isSelected(item.id)" name="check" :size="10" />
          </span>
          <span class="cleanup-chip-label">{{ item.label }}</span>
          <span v-if="estimateOf(item.id, stats) !== null" class="cleanup-chip-size">
            {{ formatBytes(estimateOf(item.id, stats) ?? 0) }}
          </span>
          <span v-else class="cleanup-chip-note">{{ estimateNote(item.id, stats) }}</span>
        </button>
      </div>

      <div v-if="isSelected('expired_runs')" class="cleanup-retention">
        <span class="hint">保留</span>
        <el-input-number
          v-model="retentionDays"
          size="small"
          :min="1"
          :max="3650"
          controls-position="right"
          class="cleanup-days"
          aria-label="清理保留天数（天）"
        />
        <span class="hint">天；更早的已结束运行会被删除（进行中不受影响）</span>
      </div>

      <div class="cleanup-footer">
        <div class="cleanup-footer-summary">
          <strong>已选 {{ summary.count }} 项</strong>
          <span class="cleanup-footer-text">· {{ summary.text }}</span>
        </div>
        <div class="cleanup-footer-actions">
          <el-button
            size="small"
            :disabled="summary.count === 0"
            :loading="previewPending"
            @click="runSelected(true)"
          >
            预览
          </el-button>
          <el-button
            type="danger"
            size="small"
            :disabled="summary.count === 0"
            :loading="runPending"
            @click="runSelected(false)"
          >
            清理选中项
          </el-button>
        </div>
      </div>

      <div v-if="cleanupResult" class="cleanup-result-panel">
        <div class="cleanup-result-head">
          <strong>{{ resultHeadline }}</strong>
          <el-button text size="small" @click="clearResult">收起</el-button>
        </div>
        <div
          v-for="row in resultRows"
          :key="row.item"
          :class="['cleanup-result-row', { failed: !row.ok }]"
        >
          <span class="cleanup-result-label">{{ row.label }}</span>
          <span class="cleanup-result-text">{{ row.text }}</span>
          <span class="cleanup-result-freed">{{ row.ok ? formatBytes(row.freedBytes) : '失败' }}</span>
        </div>
        <Notice v-if="failedRows.length > 0" severity="warning" variant="compact" class="cleanup-failed">
          有 {{ failedRows.length }} 项失败：{{ failedRows.map((row) => row.label).join('、') }}
          （可能正被占用或数据库正忙，可稍后重试）。
        </Notice>
      </div>

      <div class="cleanup-highrisk">
        <span class="cleanup-highrisk-label">高风险操作</span>
        <el-button type="danger" text size="small" :loading="clearingRuns" @click="clearAllRuns">
          清除全部运行记录与产物
        </el-button>
        <span class="cleanup-sep">·</span>
        <el-button type="danger" text size="small" :loading="resetPending" @click="resetSettings">
          恢复默认设置
        </el-button>
      </div>
    </SettingsSection>
  </div>
</template>

<style scoped>
.settings-note {
  padding: 8px 0;
  border-top: 1px solid var(--line-soft);
  color: var(--muted-2);
  font-size: 10.5px;
  line-height: 1.5;
}

/* ---------------------------------------------------------------- 存储统计 */
.storage-top {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 4px 0 10px;
}

.storage-total {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}

.storage-total-label {
  color: var(--muted);
  font-size: 11.5px;
}

.storage-total-value {
  color: var(--ink);
  font-family: var(--mono);
  font-size: 22px;
  font-weight: 600;
  letter-spacing: -0.02em;
}

.storage-total-hint {
  color: var(--muted-2);
  font-size: 10.5px;
}

.storage-bar {
  display: flex;
  height: 12px;
  overflow: hidden;
  border-radius: 6px;
  background: var(--surface-2);
}

.storage-bar-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  color: var(--muted-2);
  font-size: 10px;
}

.storage-seg {
  display: block;
  height: 100%;
  min-width: 2px;
  transition: width 200ms var(--ease-out);
}

/* 科目配色（仅数据可视化用；与图例 dot 同一组） */
.seg-database {
  background: var(--accent);
}

.seg-artifacts {
  background: var(--info);
}

.seg-reports {
  background: var(--warn);
}

.seg-diag {
  background: var(--pass);
}

.seg-log {
  background: var(--muted);
}

.seg-scripts {
  background: var(--muted-2);
}

.seg-other {
  background: var(--line-strong);
}

.storage-legend {
  display: grid;
  gap: 2px 18px;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  padding: 2px 0 8px;
}

.storage-legend-item {
  display: flex;
  gap: 6px;
  align-items: center;
  min-width: 0;
  padding: 3px 0;
}

.storage-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 2px;
}

.storage-legend-label {
  overflow: hidden;
  color: var(--ink-2);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.storage-legend-note {
  color: var(--muted-2);
  font-size: 10px;
  font-style: normal;
  white-space: nowrap;
}

.storage-legend-size {
  margin-left: auto;
  color: var(--ink);
  font-family: var(--mono);
  font-size: 11px;
}

.storage-legend-percent {
  width: 40px;
  color: var(--muted-2);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.storage-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  padding-top: 8px;
  border-top: 1px solid var(--line-soft);
  color: var(--muted-2);
  font-size: 10.5px;
}

/* ---------------------------------------------------------------- 清理中心 */
.cleanup-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 2px 0 10px;
}

.cleanup-chip {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  height: 30px;
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--panel);
  color: var(--ink-2);
  font-size: 11.5px;
  cursor: pointer;
  transition:
    border-color var(--d1) var(--ease-out),
    background var(--d1) var(--ease-out);
}

.cleanup-chip:hover {
  border-color: var(--line-strong);
  background: var(--panel-2);
}

.cleanup-chip.selected {
  border-color: var(--accent-line);
  background: var(--accent-soft);
}

.cleanup-check {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  border: 1px solid var(--line-strong);
  border-radius: 4px;
  background: var(--panel);
  color: #fff;
}

.cleanup-chip.selected .cleanup-check {
  border-color: var(--accent-fill);
  background: var(--accent-fill);
}

.cleanup-chip-size {
  color: var(--muted);
  font-family: var(--mono);
  font-size: 10.5px;
}

.cleanup-chip-note {
  color: var(--muted-2);
  font-size: 10px;
}

.cleanup-chip.risk-danger .cleanup-chip-label {
  color: var(--fail);
}

.cleanup-retention {
  display: flex;
  gap: 6px;
  align-items: center;
  flex-wrap: wrap;
  margin: 0 0 10px;
  color: var(--muted-2);
}

.cleanup-days {
  flex: none;
  width: 96px;
}

.cleanup-footer {
  display: flex;
  gap: 10px;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  padding: 9px 11px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--panel-2);
}

.cleanup-footer-summary {
  display: flex;
  gap: 6px;
  align-items: baseline;
  min-width: 0;
  color: var(--ink);
  font-size: 11.5px;
}

.cleanup-footer-text {
  color: var(--muted);
}

.cleanup-footer-actions {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
  margin-left: auto;
}

.cleanup-result-panel {
  margin-top: 10px;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-2);
}

.cleanup-result-head {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  color: var(--ink);
  font-size: 11.5px;
}

.cleanup-result-row {
  display: grid;
  grid-template-columns: 132px minmax(0, 1fr) 88px;
  gap: 10px;
  padding: 4px 0;
  border-top: 1px dashed var(--line-soft);
  font-size: 11px;
}

.cleanup-result-row:first-of-type {
  margin-top: 4px;
}

.cleanup-result-label {
  color: var(--ink);
}

.cleanup-result-text {
  color: var(--muted-2);
}

.cleanup-result-freed {
  color: var(--pass);
  font-family: var(--mono);
  text-align: right;
}

.cleanup-result-row.failed .cleanup-result-label,
.cleanup-result-row.failed .cleanup-result-freed {
  color: var(--fail);
}

.cleanup-failed {
  margin-top: 6px;
}

.cleanup-highrisk {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
  margin-top: 10px;
  padding-top: 9px;
  border-top: 1px solid var(--line-soft);
  color: var(--muted-2);
  font-size: 10.5px;
}

.cleanup-highrisk-label {
  color: var(--muted);
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.cleanup-sep {
  color: var(--line-strong);
}

@media (max-width: 720px) {
  .storage-legend {
    grid-template-columns: 1fr;
  }

  .storage-total-value {
    font-size: 19px;
  }

  .cleanup-result-row {
    grid-template-columns: 96px minmax(0, 1fr) 76px;
  }
}
</style>
