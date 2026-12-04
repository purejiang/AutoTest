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

    <!-- ============================================================ 存储统计（按科目） -->
    <SettingsSection
      title="存储统计"
      desc="按科目统计实际磁盘占用；占比相对「数据目录 + 脚本目录」总占用。"
    >
      <template #actions>
        <el-button size="small" :loading="statsQuery.isFetching.value" @click="statsQuery.refetch()">
          <SignalIcon name="refresh" :size="12" />
          刷新统计
        </el-button>
      </template>

      <el-skeleton v-if="statsQuery.isLoading.value" :rows="5" animated />
      <Notice v-else-if="statsQuery.isError.value" severity="warning" title="统计加载失败">
        {{ describeApiError(statsQuery.error.value) }}
      </Notice>
      <template v-else-if="stats && breakdown">
        <div class="storage-list">
          <div v-for="row in breakdown.rows" :key="row.id" class="storage-row">
            <div class="storage-main">
              <span class="storage-label">{{ row.label }}</span>
              <span v-if="row.note" class="storage-note">{{ row.note }}</span>
            </div>
            <div class="storage-bar" aria-hidden="true">
              <span :style="{ width: `${Math.min(100, row.percent)}%` }" />
            </div>
            <div class="storage-metrics">
              <span class="storage-percent">{{ row.percent.toFixed(1) }}%</span>
              <strong class="storage-size">{{ formatBytes(row.size) }}</strong>
            </div>
          </div>
          <div class="storage-row storage-total">
            <div class="storage-main">
              <span class="storage-label">总计</span>
              <span class="storage-note">数据目录 + 脚本目录</span>
            </div>
            <div class="storage-bar" aria-hidden="true"><span style="width: 100%" /></div>
            <div class="storage-metrics">
              <span class="storage-percent">100%</span>
              <strong class="storage-size">{{ formatBytes(breakdown.total) }}</strong>
            </div>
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
      desc="多选要清理的科目，先预览再一键清理；单项失败不影响其他项。"
      tone="danger"
    >
      <template #actions>
        <el-button size="small" @click="toggleAll">{{ allSelected ? '清空选择' : '全选' }}</el-button>
      </template>

      <div class="cleanup-list">
        <div
          v-for="item in CLEANUP_ITEMS"
          :key="item.id"
          :class="['cleanup-item', { selected: isSelected(item.id) }]"
        >
          <el-checkbox
            :model-value="isSelected(item.id)"
            :aria-label="`选择 ${item.label}`"
            @update:model-value="toggleItem(item.id, Boolean($event))"
          />
          <div class="cleanup-main">
            <div class="cleanup-title">
              <span>{{ item.label }}</span>
              <StatusTag :tone="riskTone(item.risk)">{{ item.riskLabel }}</StatusTag>
            </div>
            <p class="cleanup-desc">{{ item.desc }}</p>
            <!-- 过期运行需要保留天数：嵌在科目行内，避免再开一个输入框 -->
            <div v-if="item.id === 'expired_runs'" class="cleanup-retention" @click.stop>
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
              <span class="hint">天内的数据；更早的已结束运行会被删除</span>
            </div>
          </div>
          <div class="cleanup-estimate">
            <template v-if="estimateOf(item.id, stats) !== null">
              <span class="cleanup-estimate-label">可释放</span>
              <strong>{{ formatBytes(estimateOf(item.id, stats) ?? 0) }}</strong>
            </template>
            <template v-else>
              <span class="cleanup-estimate-label">{{ estimateNote(item.id, stats) }}</span>
            </template>
          </div>
        </div>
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

      <div class="cleanup-subhead">高风险操作（不参与多选，需单独确认）</div>

      <PrefRow
        label="清除全部运行记录与产物"
        hint="永久删除全部已结束的运行及其截图 / 录屏 / 日志 / 报告；脚本与设置不受影响，进行中的运行不会被删除。"
      >
        <el-button type="danger" size="small" :loading="clearingRuns" @click="clearAllRuns">
          清除全部
        </el-button>
      </PrefRow>

      <PrefRow
        label="恢复默认设置"
        hint="清空配置文件里的覆盖值，所有设置回到代码默认值；脚本、运行记录与产物不受影响。"
      >
        <el-button type="danger" size="small" :loading="resetPending" @click="resetSettings">
          恢复默认
        </el-button>
      </PrefRow>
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
.storage-list {
  padding: 4px 0;
}

.storage-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(90px, 1.2fr) 128px;
  gap: 14px;
  align-items: center;
  padding: 7px 0;
  border-bottom: 1px solid var(--line-soft);
}

.storage-row:last-child {
  border-bottom: 0;
}

.storage-main {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.storage-label {
  color: var(--ink);
  font-size: 12px;
}

.storage-note {
  color: var(--muted-2);
  font-size: 10.5px;
  line-height: 1.4;
}

.storage-bar {
  height: 6px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--surface-2);
}

.storage-bar > span {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--accent);
}

.storage-metrics {
  display: flex;
  align-items: baseline;
  justify-content: flex-end;
  gap: 8px;
  font-variant-numeric: tabular-nums;
}

.storage-percent {
  width: 40px;
  color: var(--muted-2);
  font-size: 10.5px;
  text-align: right;
}

.storage-size {
  color: var(--ink);
  font-family: var(--mono);
  font-size: 11px;
}

.storage-total {
  padding-top: 9px;
  border-top: 1px solid var(--line);
}

.storage-total .storage-label {
  font-weight: 600;
}

.storage-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  padding: 8px 0 2px;
  border-top: 1px solid var(--line-soft);
  color: var(--muted-2);
  font-size: 10.5px;
}

/* ---------------------------------------------------------------- 清理中心 */
.cleanup-list {
  padding: 2px 0;
}

.cleanup-item {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) 132px;
  gap: 10px;
  align-items: start;
  padding: 10px 0;
  border-bottom: 1px solid var(--line-soft);
}

.cleanup-item.selected {
  background: var(--surface-2);
}

.cleanup-item > :first-child {
  margin-top: 1px;
}

.cleanup-main {
  min-width: 0;
}

.cleanup-title {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--ink);
  font-size: 12px;
  font-weight: 500;
}

.cleanup-desc {
  margin: 2px 0 0;
  color: var(--muted-2);
  font-size: 11px;
  line-height: 1.5;
}

.cleanup-retention {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 6px;
}

.cleanup-days {
  flex: none;
  width: 96px;
}

.cleanup-estimate {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 1px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.cleanup-estimate-label {
  color: var(--muted-2);
  font-size: 10.5px;
  line-height: 1.4;
}

.cleanup-estimate strong {
  color: var(--ink);
  font-family: var(--mono);
  font-size: 11px;
}

/* 底部固定汇总条：滚动到清理中心任意位置都能看到「已选 / 预计释放」与操作 */
.cleanup-footer {
  position: sticky;
  bottom: calc(8px + var(--status));
  z-index: 5;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin: 10px 0;
  padding: 9px 11px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface);
  box-shadow: var(--shadow-md);
}

.cleanup-footer-summary {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
  color: var(--ink);
  font-size: 11.5px;
}

.cleanup-footer-text {
  color: var(--muted);
}

.cleanup-footer-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-left: auto;
}

.cleanup-result-panel {
  margin: 4px 0 10px;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-2);
}

.cleanup-result-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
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
  color: var(--green);
  font-family: var(--mono);
  text-align: right;
}

.cleanup-result-row.failed .cleanup-result-label,
.cleanup-result-row.failed .cleanup-result-freed {
  color: var(--red);
}

.cleanup-failed {
  margin-top: 6px;
}

.cleanup-subhead {
  margin-top: 4px;
  padding: 10px 0 2px;
  border-top: 1px solid var(--line-soft);
  color: var(--muted-2);
  font-size: 10.5px;
}

@media (max-width: 720px) {
  .storage-row {
    grid-template-columns: minmax(0, 1fr) 110px;
    gap: 4px 12px;
  }

  .storage-row .storage-bar {
    grid-column: 1 / -1;
    grid-row: 2;
  }

  .storage-metrics {
    justify-content: flex-end;
  }

  .cleanup-item {
    grid-template-columns: auto minmax(0, 1fr);
  }

  .cleanup-estimate {
    grid-column: 2;
    flex-direction: row;
    align-items: baseline;
    justify-content: flex-start;
    gap: 6px;
  }

  .cleanup-result-row {
    grid-template-columns: minmax(0, 1fr) 78px;
  }

  .cleanup-result-text {
    grid-column: 1 / -1;
    grid-row: 2;
  }
}
</style>