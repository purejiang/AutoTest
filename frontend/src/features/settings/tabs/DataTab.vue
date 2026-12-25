<script setup lang="ts">
// 设置 → 数据：数据位置、保留与报告、存储统计（科目 + 占比）、清理中心（多选一键清理）。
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
  describeCleanupDetail,
  estimateNote,
  estimateOf,
  summarizeSelection,
  type CleanupGroup,
  type CleanupRisk,
  type StorageGroup,
} from '../lib/cleanupPlan'
import { useSettingsDraftContext } from '../useSettingsDraft'

const {
  values,
  entriesFor,
  sourceOf,
  configFile,
  setValue,
  deleteOverride,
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
// 一条 100% 分段条代替每科一条进度条：一眼看出谁占大头。
const barSegments = computed(() => (breakdown.value?.groups ?? []).filter((group) => group.size > 0))
const barAria = computed(() => {
  const data = breakdown.value
  if (!data || data.total === 0) return '暂无磁盘占用数据'
  return data.groups.map((group) => `${group.label} ${group.percent.toFixed(1)}%`).join('，')
})

function groupItemsText(group: StorageGroup): string {
  const parts = group.items
    .filter((item) => item.size > 0)
    .map((item) => `${item.label} ${formatBytes(item.size)}`)
  return parts.length > 0 ? parts.join(' · ') : (group.note ?? '')
}

// ---- 清理弹窗（入口在存储统计卡 actions 右侧「清理」） ----
const cleanupDialogOpen = ref(false)
const selectedItems = ref<CleanupItemId[]>([])
const allRunsSelected = ref(false)
const summary = computed(() => summarizeSelection(selectedItems.value, stats.value))
const totalSelectedCount = computed(
  () => selectedItems.value.length + (allRunsSelected.value ? 1 : 0),
)
const summaryText = computed(() => {
  if (allRunsSelected.value && selectedItems.value.length === 0) return '将清除全部已结束运行'
  const base = summary.value.text
  return allRunsSelected.value ? `${base} · 另含全部运行记录` : base
})
const CLEANUP_GROUP_ORDER: CleanupGroup[] = ['运行产物', '日志与诊断', '数据库', '脚本']
const cleanupGroups = computed(() =>
  CLEANUP_GROUP_ORDER.map((name) => ({
    name,
    items: CLEANUP_ITEMS.filter((item) => item.group === name),
  })),
)
const allSelected = computed(() => selectedItems.value.length === CLEANUP_ITEMS.length)

type ItemState = { state: 'idle' | 'pending' | 'ok' | 'failed'; freedBytes: number; text: string }
const itemStates = ref<Record<string, ItemState>>({})
const previewing = ref(false)
const running = ref(false)
const cleanupBusy = computed(() => previewing.value || running.value)
const cleanupOutcome = ref('')

function stateOf(id: string): ItemState {
  return itemStates.value[id] ?? { state: 'idle', freedBytes: 0, text: '' }
}

function isSelected(id: CleanupItemId): boolean {
  return selectedItems.value.includes(id)
}

function toggleItem(id: CleanupItemId, checked: boolean): void {
  selectedItems.value = checked
    ? [...new Set([...selectedItems.value, id])]
    : selectedItems.value.filter((item) => item !== id)
  const next = { ...itemStates.value }
  delete next[id]
  itemStates.value = next
  cleanupOutcome.value = ''
}

function toggleAll(): void {
  selectedItems.value = allSelected.value ? [] : CLEANUP_ITEMS.map((item) => item.id)
  itemStates.value = {}
  cleanupOutcome.value = ''
}

function toggleAllRuns(): void {
  allRunsSelected.value = !allRunsSelected.value
  const next = { ...itemStates.value }
  delete next.all_runs
  itemStates.value = next
  cleanupOutcome.value = ''
}

function riskTone(risk: CleanupRisk): 'green' | 'amber' | 'red' {
  if (risk === 'danger') return 'red'
  if (risk === 'caution') return 'amber'
  return 'green'
}

function openCleanupDialog(): void {
  cleanupDialogOpen.value = true
  itemStates.value = {}
  cleanupOutcome.value = ''
}

function closeCleanupDialog(): void {
  cleanupDialogOpen.value = false
}

/** 逐项执行（预览 dry_run / 真清理）：每项单独请求，行内显示 pending → 结果。 */
async function runSelected(dryRun: boolean): Promise<void> {
  if (totalSelectedCount.value === 0) {
    ElMessage.info('先选择要清理的科目')
    return
  }
  if (!dryRun) {
    const extra = allRunsSelected.value ? '另有「全部运行记录与产物」将被永久删除。' : ''
    try {
      await ElMessageBox.confirm(
        `${cleanupConfirmText(selectedItems.value, stats.value)}${extra}此操作不可撤销。`,
        '一键清理',
        { type: 'warning', confirmButtonText: '清理', cancelButtonText: '取消' },
      )
    } catch {
      return
    }
  }
  const ids = [...selectedItems.value]
  const pending = dryRun ? previewing : running
  pending.value = true
  cleanupOutcome.value = ''
  const init: Record<string, ItemState> = {}
  for (const id of ids) init[id] = { state: 'pending', freedBytes: 0, text: dryRun ? '估算中…' : '清理中…' }
  if (allRunsSelected.value) init.all_runs = { state: 'pending', freedBytes: 0, text: '统计中…' }
  itemStates.value = init
  let totalBytes = 0
  let failures = 0
  for (const id of ids) {
    try {
      const result = await cleanupSelected.mutateAsync({
        items: [id],
        retention_days: retentionDays.value,
        dry_run: dryRun,
      })
      const failure = result.failed.find((item) => item.item === id)
      if (failure) {
        itemStates.value[id] = { state: 'failed', freedBytes: 0, text: failure.message }
        failures += 1
        continue
      }
      const item = result.items.find((entry) => entry.item === id)
      const freedBytes = item?.freed_bytes ?? 0
      totalBytes += freedBytes
      itemStates.value[id] = {
        state: 'ok',
        freedBytes,
        text: item ? describeCleanupDetail(id, item.detail) : '',
      }
    } catch (error) {
      itemStates.value[id] = { state: 'failed', freedBytes: 0, text: describeApiError(error) }
      failures += 1
    }
  }

  if (allRunsSelected.value) {
    try {
      if (dryRun) {
        const { ids: runIds, truncated } = await fetchTerminalRunIds()
        itemStates.value.all_runs = {
          state: 'ok',
          freedBytes: 0,
          text: truncated ? '超过 1 万条，需先按保留天数清理' : `命中 ${runIds.length} 条已结束运行`,
        }
      } else {
        const outcome = await deleteAllTerminalRuns()
        if (outcome.failed > 0) failures += 1
        itemStates.value.all_runs = {
          state: outcome.failed > 0 ? 'failed' : 'ok',
          freedBytes: 0,
          text: outcome.text,
        }
      }
    } catch (error) {
      itemStates.value.all_runs = { state: 'failed', freedBytes: 0, text: describeApiError(error) }
      failures += 1
    }
  }

  pending.value = false
  const suffix = failures > 0 ? ` · ${failures} 项失败` : ''
  cleanupOutcome.value = dryRun
    ? `预览完成 · 预计释放 ${formatBytes(totalBytes)}（未删除任何数据）${suffix}`
    : `清理完成 · 已释放 ${formatBytes(totalBytes)}${suffix}`
  if (dryRun) ElMessage.success(`预览完成：预计释放 ${formatBytes(totalBytes)}`)
  else {
    ElMessage.success(`清理完成：释放 ${formatBytes(totalBytes)}`)
    await statsQuery.refetch()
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

/** 「全部运行记录与产物」：分页取终态运行，按批删除（≤200/批）。 */
async function deleteAllTerminalRuns(): Promise<{ deleted: number; failed: number; text: string }> {
  const { ids, truncated } = await fetchTerminalRunIds()
  if (truncated) {
    return { deleted: 0, failed: 0, text: '运行记录超过 1 万条，请先用「过期运行与产物」清理' }
  }
  if (ids.length === 0) return { deleted: 0, failed: 0, text: '没有可删除的已结束运行' }
  let deleted = 0
  let failed = 0
  for (let index = 0; index < ids.length; index += 200) {
    const result = await bulkDeleteMutation.mutateAsync(ids.slice(index, index + 200))
    deleted += result.deleted ?? 0
    failed += result.failed?.length ?? 0
  }
  return {
    deleted,
    failed,
    text: `删除 ${deleted} 条运行${failed > 0 ? `，${failed} 条失败（可能仍在运行）` : ''}`,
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

    <SettingsSection title="保留与报告" desc="运行记录与产物的保留天数、报告体积上限与自动报告。">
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

    <!-- ============================================================ 存储统计 + 清理（同一张卡） -->
    <SettingsSection
      title="存储统计"
      desc="按大类统计实际占用；清理也在这里展开，逐项执行。"
    >
      <template #actions>
        <el-button size="small" :loading="statsQuery.isFetching.value" @click="statsQuery.refetch()">
          <SignalIcon name="refresh" :size="12" />
          刷新统计
        </el-button>
        <el-button size="small" @click="openCleanupDialog">
          <SignalIcon name="trash" :size="12" />
          清理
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

        <div class="storage-groups">
          <div v-for="group in breakdown.groups" :key="group.id" class="storage-group">
            <div class="storage-group-head">
              <span :class="['storage-dot', `seg-${group.id}`]" aria-hidden="true" />
              <span class="storage-group-label">{{ group.label }}</span>
              <em v-if="group.note" class="storage-group-note">{{ group.note }}</em>
              <strong class="storage-group-size">{{ formatBytes(group.size) }}</strong>
              <span class="storage-group-percent">{{ group.percent.toFixed(1) }}%</span>
            </div>
            <p v-if="group.items.length > 0" class="storage-group-items">{{ groupItemsText(group) }}</p>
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

    <!-- ============================================================ 清理弹窗 -->
    <el-dialog
      v-model="cleanupDialogOpen"
      title="清理存储"
      width="680px"
      append-to-body
      class="cleanup-dialog"
      @closed="closeCleanupDialog"
    >
      <div class="cleanup-dialog-head">
        <span>
          当前总占用 <strong>{{ formatBytes(breakdown?.total ?? 0) }}</strong>
          <template v-if="stats?.db_free_bytes">
            · 数据库可回收 <strong>{{ formatBytes(stats.db_free_bytes) }}</strong>
          </template>
        </span>
        <el-button text size="small" @click="toggleAll">
          {{ allSelected ? '清空选择' : '全选科目' }}
        </el-button>
      </div>

      <div class="cleanup-groups">
        <div v-for="group in cleanupGroups" :key="group.name" class="cleanup-group">
          <div class="cleanup-group-title">{{ group.name }}</div>
          <div
            v-for="item in group.items"
            :key="item.id"
            :class="[
              'cleanup-row',
              { selected: isSelected(item.id), failed: stateOf(item.id).state === 'failed' },
            ]"
          >
            <button
              type="button"
              class="cleanup-row-toggle"
              :aria-pressed="isSelected(item.id)"
              :title="`${item.desc}（${item.riskLabel}）`"
              @click="toggleItem(item.id, !isSelected(item.id))"
            >
              <span class="cleanup-check" aria-hidden="true">
                <SignalIcon v-if="isSelected(item.id)" name="check" :size="10" />
              </span>
              <span class="cleanup-row-label">{{ item.label }}</span>
              <StatusTag :tone="riskTone(item.risk)">{{ item.riskLabel }}</StatusTag>
            </button>
            <span class="cleanup-row-estimate">
              {{ estimateOf(item.id, stats) !== null
                ? formatBytes(estimateOf(item.id, stats) ?? 0)
                : estimateNote(item.id, stats) }}
            </span>
            <span class="cleanup-row-status">
              <span v-if="stateOf(item.id).state === 'pending'" class="cleanup-spinner" aria-label="进行中" />
              <span v-else-if="stateOf(item.id).state === 'ok'" class="cleanup-ok">
                ✓ {{ formatBytes(stateOf(item.id).freedBytes) }}
              </span>
              <span
                v-else-if="stateOf(item.id).state === 'failed'"
                class="cleanup-fail"
                :title="stateOf(item.id).text"
              >
                ✕ 失败
              </span>
            </span>
          </div>
        </div>

        <div class="cleanup-group cleanup-group-highrisk">
          <div class="cleanup-group-title">全部</div>
          <div :class="['cleanup-row', { selected: allRunsSelected, failed: stateOf('all_runs').state === 'failed' }]">
            <button
              type="button"
              class="cleanup-row-toggle"
              :aria-pressed="allRunsSelected"
              title="永久删除全部已结束的运行及其截图 / 录屏 / 日志 / 报告；进行中的运行不会被删除。"
              @click="toggleAllRuns"
            >
              <span class="cleanup-check" aria-hidden="true">
                <SignalIcon v-if="allRunsSelected" name="check" :size="10" />
              </span>
              <span class="cleanup-row-label">全部运行记录与产物</span>
              <StatusTag tone="red">不可恢复</StatusTag>
            </button>
            <span class="cleanup-row-estimate">清除所有已结束运行</span>
            <span class="cleanup-row-status">
              <span v-if="stateOf('all_runs').state === 'pending'" class="cleanup-spinner" aria-label="进行中" />
              <span v-else-if="stateOf('all_runs').state === 'ok'" class="cleanup-ok" :title="stateOf('all_runs').text">
                ✓ 完成
              </span>
              <span
                v-else-if="stateOf('all_runs').state === 'failed'"
                class="cleanup-fail"
                :title="stateOf('all_runs').text"
              >
                ✕ 失败
              </span>
            </span>
          </div>
        </div>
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

      <p v-if="cleanupOutcome" class="cleanup-outcome" aria-live="polite">{{ cleanupOutcome }}</p>

      <template #footer>
        <div class="cleanup-dialog-foot">
          <span class="cleanup-footer-summary">
            已选 {{ totalSelectedCount }} 项 · {{ summaryText }}
          </span>
          <span class="spacer" />
          <el-button size="small" @click="closeCleanupDialog">关闭</el-button>
          <el-button
            size="small"
            :disabled="totalSelectedCount === 0 || cleanupBusy"
            :loading="previewing"
            @click="runSelected(true)"
          >
            预览
          </el-button>
          <el-button
            type="danger"
            size="small"
            :disabled="totalSelectedCount === 0 || cleanupBusy"
            :loading="running"
            @click="runSelected(false)"
          >
            一键清理
          </el-button>
        </div>
      </template>
    </el-dialog>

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

/* 大类配色（仅数据可视化用；与图例 dot 同一组） */
.seg-scripts {
  background: var(--muted-2);
}

.seg-runs {
  background: var(--warn);
}

.seg-logs {
  background: var(--info);
}

.seg-database {
  background: var(--accent);
}

.seg-other {
  background: var(--line-strong);
}

.storage-groups {
  display: grid;
  gap: 1px 20px;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  padding: 2px 0 8px;
}

.storage-group {
  min-width: 0;
  padding: 4px 0;
}

.storage-group-head {
  display: flex;
  gap: 6px;
  align-items: center;
  min-width: 0;
}

.storage-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 2px;
}

.storage-group-label {
  color: var(--ink);
  font-size: 11.5px;
  white-space: nowrap;
}

.storage-group-note {
  overflow: hidden;
  color: var(--muted-2);
  font-size: 10px;
  font-style: normal;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.storage-group-size {
  margin-left: auto;
  color: var(--ink);
  font-family: var(--mono);
  font-size: 11px;
  white-space: nowrap;
}

.storage-group-percent {
  width: 40px;
  color: var(--muted-2);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.storage-group-items {
  margin: 2px 0 0 13px;
  overflow: hidden;
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 9.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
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

/* ---------------------------------------------------------------- 清理弹窗 */
.cleanup-dialog-head {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  padding-bottom: 10px;
  color: var(--muted);
  font-size: 11.5px;
}

.cleanup-dialog-head strong {
  color: var(--ink);
  font-family: var(--mono);
  font-weight: 600;
}

.cleanup-groups {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.cleanup-group {
  display: flex;
  gap: 10px;
  align-items: flex-start;
}

.cleanup-group-title {
  flex: none;
  width: 68px;
  padding-top: 6px;
  color: var(--muted-2);
  font-size: 10px;
  text-align: right;
}

.cleanup-group .cleanup-row {
  flex: 1;
  min-width: 0;
}

.cleanup-group-highrisk {
  margin-top: 4px;
  padding-top: 8px;
  border-top: 1px solid var(--line-soft);
}

.cleanup-row {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 4px 6px;
  border: 1px solid transparent;
  border-radius: 6px;
}

.cleanup-row:hover {
  background: var(--panel-2);
}

.cleanup-row.selected {
  border-color: var(--accent-line);
  background: var(--accent-soft);
}

.cleanup-row-toggle {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--ink-2);
  font-size: 11.5px;
  cursor: pointer;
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

.cleanup-row.selected .cleanup-check {
  border-color: var(--accent-fill);
  background: var(--accent-fill);
}

.cleanup-row-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cleanup-row-estimate {
  margin-left: auto;
  color: var(--muted);
  font-family: var(--mono);
  font-size: 10px;
  white-space: nowrap;
}

.cleanup-row-status {
  flex: none;
  min-width: 68px;
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 10px;
  text-align: right;
}

.cleanup-ok {
  color: var(--pass);
}

.cleanup-fail {
  color: var(--fail);
}

.cleanup-spinner {
  display: inline-block;
  width: 11px;
  height: 11px;
  border: 1.5px solid var(--line-strong);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: cleanup-spin 700ms linear infinite;
}

@keyframes cleanup-spin {
  to {
    transform: rotate(360deg);
  }
}

.cleanup-retention {
  display: flex;
  gap: 6px;
  align-items: center;
  flex-wrap: wrap;
  margin: 10px 0 0;
  color: var(--muted-2);
}

.cleanup-days {
  flex: none;
  width: 96px;
}

.cleanup-dialog-foot {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}

.cleanup-footer-summary {
  min-width: 0;
  color: var(--muted);
  font-size: 11px;
}

.cleanup-footer-summary::first-line {
  color: var(--ink);
}

.cleanup-outcome {
  margin: 10px 0 0;
  color: var(--ink-2);
  font-size: 11px;
}

@media (max-width: 860px) {
  .storage-groups {
    grid-template-columns: 1fr;
  }

  .cleanup-group {
    flex-direction: column;
    gap: 2px;
  }

  .cleanup-group-title {
    width: auto;
    padding-top: 2px;
    text-align: left;
  }
}

@media (max-width: 640px) {
  .storage-total-value {
    font-size: 19px;
  }

  .cleanup-row-estimate {
    display: none;
  }
}
</style>
