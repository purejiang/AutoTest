<script setup lang="ts">
// 设置 → 数据与危险区：数据位置、保留策略、存储统计、危险操作（二次确认）。
// 清理复用现有 POST /api/maintenance/cleanup（按保留天数删旧运行/产物/报告）；
// 清空运行记录复用 GET /runs + POST /runs/bulk-delete；恢复默认复用 POST /api/settings/reset。
// 全部为前端编排，不新增后端接口。
import { ElMessage, ElMessageBox } from 'element-plus'
import { computed, ref, watch } from 'vue'

import { describeApiError } from '@/api/client'
import {
  fetchRunIds,
  useBulkDeleteRunsForMaintenance,
  useCleanup,
  useHealth,
  useMaintenanceStats,
  useOrphanCleanup,
  useVacuumDatabase,
  type OrphanCleanupResult,
} from '@/api/settings'
import { copyText } from '@/lib/clipboard'
import { formatBytes, formatDateTime } from '@/lib/format'
import Notice from '@/components/Notice.vue'
import SignalIcon from '@/components/SignalIcon.vue'

import PrefRow from '../PrefRow.vue'
import SettingField from '../SettingField.vue'
import SettingsSection from '../SettingsSection.vue'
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
const cleanupMutation = useCleanup()
const cleanupResult = cleanupMutation.data
const bulkDeleteMutation = useBulkDeleteRunsForMaintenance()
const orphanMutation = useOrphanCleanup()
const vacuumMutation = useVacuumDatabase()
const orphanResult = ref<OrphanCleanupResult | null>(null)

const retentionDays = ref<number | undefined>(undefined)
const dryRun = ref(true)

watch(
  () => stats.value,
  (data) => {
    if (data) retentionDays.value = data.retention_days
  },
  { immediate: true },
)

const CLEANUP_LABELS: Record<string, string> = {
  dry_run: '演练',
  retention_days: '保留天数',
  cutoff: '截止时间',
  runs_matched: '命中运行',
  runs_deleted: '删除运行',
  artifacts_matched: '命中产物',
  artifacts_deleted: '删除产物',
  files_deleted: '删除文件',
  freed_bytes: '释放空间',
}

const cleanupSummary = computed(() => {
  const data = cleanupResult.value
  if (!data) return ''
  const parts: string[] = []
  for (const [key, label] of Object.entries(CLEANUP_LABELS)) {
    const value = data[key]
    if (value === undefined || value === null) continue
    const text = key === 'freed_bytes' && typeof value === 'number' ? formatBytes(value) : String(value)
    parts.push(`${label} ${text}`)
  }
  return parts.join(' · ')
})

async function runCleanup(): Promise<void> {
  if (!dryRun.value) {
    const days = retentionDays.value ?? stats.value?.retention_days ?? 30
    try {
      await ElMessageBox.confirm(
        `将永久删除早于 ${days} 天、状态已结束的运行记录、产物文件与报告（当前共 ${
          stats.value?.runs ?? 0
        } 条运行、${stats.value?.artifacts ?? 0} 个产物）。脚本、设置与运行中的任务不受影响，此操作不可撤销。`,
        '清理过期运行与产物',
        { type: 'warning', confirmButtonText: '清理', cancelButtonText: '取消' },
      )
    } catch {
      return
    }
  }
  try {
    await cleanupMutation.mutateAsync({ retention_days: retentionDays.value, dry_run: dryRun.value })
    if (dryRun.value) ElMessage.success('演练完成（未删除任何数据）')
    else ElMessage.success('清理完成')
  } catch {
    // 全局错误提示
  }
}

const orphanSummary = computed(() => {
  const data = orphanResult.value
  if (!data) return ''
  return [
    `报告 ${data.report_files} 个 / ${formatBytes(data.report_bytes)}`,
    `产物 ${data.artifact_files} 个 / ${formatBytes(data.artifact_bytes)}`,
    `预计释放 ${formatBytes(data.freed_bytes)}`,
    data.dry_run ? '（预览，未删除）' : `（已删除，含失效记录 ${data.report_rows + data.artifact_rows} 条）`,
  ].join(' · ')
})

async function runOrphanCleanup(dryRun: boolean): Promise<void> {
  if (!dryRun) {
    try {
      await ElMessageBox.confirm(
        '将永久删除数据库已没有引用的报告 / 产物文件（历史删除运行记录遗留）。仍被任何运行记录引用的文件不会被删除。',
        '清理无主文件',
        { type: 'warning', confirmButtonText: '清理', cancelButtonText: '取消' },
      )
    } catch {
      return
    }
  }
  try {
    orphanResult.value = await orphanMutation.mutateAsync(dryRun)
    ElMessage.success(dryRun ? '预览完成（未删除任何文件）' : '无主文件已清理')
  } catch {
    // 全局错误提示
  }
}

async function runVacuum(): Promise<void> {
  const free = stats.value?.db_free_bytes
  try {
    await ElMessageBox.confirm(
      `整理数据库会 checkpoint WAL 并 VACUUM，回收约 ${formatBytes(free ?? 0)} 空闲空间；期间后端会短暂不可用，不要在其他页面执行运行/保存。`,
      '整理数据库',
      { type: 'warning', confirmButtonText: '开始整理', cancelButtonText: '取消' },
    )
  } catch {
    return
  }
  try {
    const result = await vacuumMutation.mutateAsync()
    ElMessage.success(`数据库整理完成，释放 ${formatBytes(result.freed_bytes)}`)
    await statsQuery.refetch()
  } catch {
    // 全局错误提示
  }
}

async function copyPath(path: string | null | undefined): Promise<void> {
  if (!path) return
  const ok = await copyText(path)
  if (ok) ElMessage.success('路径已复制')
  else ElMessage.warning('复制失败，请手动选择路径')
}

// ---- 清除全部运行记录（危险）：分页取终态运行，再复用 POST /runs/bulk-delete（≤200/次）。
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
      ElMessage.warning('运行记录超过 1 万条，请先用「清理过期运行与产物」按保留天数清理，再重试')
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

    <SettingsSection title="存储统计" desc="数据库 / 产物 / 报告 / 目录的实际占用，只读。">
      <template #actions>
        <el-button size="small" :loading="statsQuery.isFetching.value" @click="statsQuery.refetch()">
          <SignalIcon name="refresh" :size="12" />
          刷新统计
        </el-button>
      </template>

      <el-skeleton v-if="statsQuery.isLoading.value" :rows="4" animated />
      <Notice v-else-if="statsQuery.isError.value" severity="warning" title="统计加载失败">
        {{ describeApiError(statsQuery.error.value) }}
      </Notice>
      <div v-else-if="stats" class="kv-grid stats-grid">
        <div class="kv">
          <span>运行记录体积</span><strong>{{ formatBytes(stats.db_size) }}</strong>
        </div>
        <div class="kv">
          <span>产物总大小</span><strong>{{ formatBytes(stats.artifacts_size) }}</strong>
        </div>
        <div class="kv">
          <span>运行记录</span><strong>{{ stats.runs }}</strong>
        </div>
        <div class="kv">
          <span>产物数量</span><strong>{{ stats.artifacts }}</strong>
        </div>
        <div class="kv">
          <span>可回收空间</span>
          <strong :title="'SQLite freelist 空闲页，可随数据库整理释放'">
            {{ stats.db_free_bytes === undefined ? '—' : formatBytes(stats.db_free_bytes) }}
          </strong>
        </div>
        <div class="kv">
          <span>报告体积</span>
          <strong>{{ stats.reports_size === undefined ? '—' : formatBytes(stats.reports_size) }}</strong>
        </div>
        <div class="kv">
          <span>数据目录总占用</span>
          <strong>{{ stats.data_dir_size === undefined ? '—' : formatBytes(stats.data_dir_size) }}</strong>
        </div>
        <div class="kv">
          <span>脚本目录占用</span>
          <strong>
            {{ stats.scripts_dir_size === undefined ? '—' : formatBytes(stats.scripts_dir_size) }}
            <template v-if="stats.trash_scripts"> · 回收站 {{ stats.trash_scripts }} 个</template>
          </strong>
        </div>
        <div class="kv">
          <span>最早记录</span><strong>{{ formatDateTime(stats.oldest_run_at) }}</strong>
        </div>
        <div class="kv">
          <span>运行保留天数</span><strong>{{ stats.retention_days }}</strong>
        </div>
      </div>
    </SettingsSection>

    <SettingsSection title="危险操作" desc="这些操作不可撤销，请确认影响范围后执行。" tone="danger">
      <PrefRow
        label="清理过期运行与产物"
        hint="按保留天数删除已结束的运行、产物与报告；脚本与设置不受影响，运行中的任务不会被删除。"
        :control-width="360"
      >
        <div class="danger-controls">
          <el-input-number
            v-model="retentionDays"
            size="small"
            :min="1"
            :max="3650"
            controls-position="right"
            class="danger-days"
            aria-label="清理保留天数（天）"
          />
          <span class="hint">天</span>
          <el-checkbox v-model="dryRun" size="small">仅演练</el-checkbox>
          <el-button
            :type="dryRun ? 'default' : 'danger'"
            size="small"
            :loading="cleanupMutation.isPending.value"
            @click="runCleanup"
          >
            {{ dryRun ? '演练清理' : '清理' }}
          </el-button>
        </div>
      </PrefRow>

      <Notice v-if="cleanupSummary" severity="info" variant="compact" class="cleanup-result">
        {{ cleanupSummary }}
      </Notice>

      <PrefRow
        label="清理无主文件"
        hint="扫描 reports/ 与 artifacts/ 中数据库已没有引用的文件（历史删除运行记录遗留的孤儿报告/产物），仍被引用的文件不会动。"
      >
        <div class="danger-controls">
          <el-button size="small" :loading="orphanMutation.isPending.value" @click="runOrphanCleanup(true)">
            预览
          </el-button>
          <el-button
            type="danger"
            size="small"
            :loading="orphanMutation.isPending.value"
            @click="runOrphanCleanup(false)"
          >
            清理
          </el-button>
        </div>
      </PrefRow>

      <Notice v-if="orphanSummary && orphanResult" severity="info" variant="compact" class="cleanup-result">
        {{ orphanSummary }}
      </Notice>

      <PrefRow
        label="整理数据库"
        hint="checkpoint WAL + VACUUM，回收 SQLite 空闲页与 WAL 体积；会短暂锁库。"
      >
        <el-button
          type="danger"
          size="small"
          :loading="vacuumMutation.isPending.value"
          @click="runVacuum"
        >
          整理
        </el-button>
      </PrefRow>

      <PrefRow label="清除全部运行记录与产物" hint="永久删除全部已结束的运行及其截图 / 录屏 / 日志 / 报告；脚本与设置不受影响，进行中的运行不会被删除。">
        <el-button type="danger" size="small" :loading="clearingRuns" @click="clearAllRuns">
          清除全部
        </el-button>
      </PrefRow>

      <PrefRow label="恢复默认设置" hint="清空配置文件里的覆盖值，所有设置回到代码默认值；脚本、运行记录与产物不受影响。">
        <el-button type="danger" size="small" :loading="resetPending" @click="resetSettings">
          恢复默认
        </el-button>
      </PrefRow>
    </SettingsSection>
  </div>
</template>

<style scoped>
.stats-grid {
  padding: 8px 0;
}

.settings-note {
  padding: 8px 0;
  border-top: 1px solid var(--line-soft);
  color: var(--muted-2);
  font-size: 10.5px;
  line-height: 1.5;
}

.danger-controls {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  flex-wrap: wrap;
  width: 100%;
}

.danger-controls .hint {
  font-size: 10.5px;
}

.danger-days {
  width: 96px;
  flex: none;
}


.cleanup-result {
  margin: 8px 0;
}
</style>