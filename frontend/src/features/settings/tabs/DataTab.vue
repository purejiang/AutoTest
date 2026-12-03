<script setup lang="ts">
// 设置 → 数据与危险区：数据位置、保留策略、存储统计与清理、危险操作（二次确认）。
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
} from '@/api/settings'
import { copyText } from '@/lib/clipboard'
import { formatBytes, formatDateTime } from '@/lib/format'
import Notice from '@/components/Notice.vue'
import SignalIcon from '@/components/SignalIcon.vue'

import SettingField from '../SettingField.vue'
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
    <section class="card settings-card">
      <div class="card-head">
        <h2>位置</h2>
        <span class="card-hint" title="配置与脚本都是文件，可直接备份或纳入版本管理；数据目录是启动项，改后需重启。">
          配置 · 脚本 · 数据
        </span>
      </div>
      <div class="card-body">
        <div class="kv">
          <span>配置文件</span>
          <strong class="code-text">{{ configFile || '—' }}</strong>
          <button type="button" class="kv-copy" title="复制配置文件路径" @click="copyPath(configFile)">
            <SignalIcon name="copy" :size="12" />
          </button>
        </div>
        <div class="kv">
          <span>脚本目录</span>
          <strong class="code-text">{{ health?.scripts_dir ?? '—' }}</strong>
          <button type="button" class="kv-copy" title="复制脚本目录" @click="copyPath(health?.scripts_dir)">
            <SignalIcon name="copy" :size="12" />
          </button>
        </div>
        <div class="kv">
          <span>数据目录</span>
          <strong class="code-text">{{ health?.data_dir ?? '—' }}</strong>
          <button type="button" class="kv-copy" title="复制数据目录" @click="copyPath(health?.data_dir)">
            <SignalIcon name="copy" :size="12" />
          </button>
        </div>
        <div class="settings-note">
          数据目录是启动项：要改请编辑配置文件或设置
          <code class="code-text">AUTOTEST_DATA_DIR</code> 后重启。运行记录在
          <RouterLink to="/scripts?tab=runs">运行记录</RouterLink> 查看，截图 / 录屏 / 日志 / 报告在运行详情的产物区查看。
        </div>
      </div>
    </section>

    <section class="card settings-card">
      <div class="card-head">
        <h2>保留策略</h2>
        <span class="card-hint" title="运行记录与产物的保留天数、报告体积上限。">保留天数 · 报告体积</span>
      </div>
      <div class="card-body settings-rows">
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
      </div>
    </section>

    <section class="card settings-card">
      <div class="card-head">
        <h2>存储统计</h2>
        <span class="card-hint" title="统计运行记录与产物占用，只读。">运行 / 产物体积</span>
        <el-button size="small" :loading="statsQuery.isFetching.value" @click="statsQuery.refetch()">
          <SignalIcon name="refresh" :size="12" />
          刷新统计
        </el-button>
      </div>
      <div class="card-body">
        <el-skeleton v-if="statsQuery.isLoading.value" :rows="4" animated />
        <Notice v-else-if="statsQuery.isError.value" severity="warning" title="统计加载失败">
          {{ describeApiError(statsQuery.error.value) }}
        </Notice>
        <div v-else-if="stats" class="kv-grid">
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
            <span>最早记录</span><strong>{{ formatDateTime(stats.oldest_run_at) }}</strong>
          </div>
          <div class="kv">
            <span>运行保留天数</span><strong>{{ stats.retention_days }}</strong>
          </div>
        </div>
      </div>
    </section>

    <section class="card danger-card">
      <div class="card-head">
        <h2><SignalIcon name="alert" :size="14" /> 危险操作</h2>
        <span class="card-hint">这些操作不可撤销，请确认影响范围后执行</span>
      </div>
      <div class="card-body">
        <div class="danger-row">
          <div class="danger-main">
            <div class="field-label">清理过期运行与产物</div>
            <div class="hint">
              按保留天数删除已结束的运行记录、产物文件与报告 zip；保留天数默认取已保存值，可在此临时调整。
              脚本与设置不受影响，运行中的任务不会被删除。
            </div>
          </div>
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
            <el-checkbox v-model="dryRun" size="small">仅演练（不删除）</el-checkbox>
            <el-button
              :type="dryRun ? 'default' : 'danger'"
              size="small"
              :loading="cleanupMutation.isPending.value"
              @click="runCleanup"
            >
              {{ dryRun ? '演练清理' : '清理' }}
            </el-button>
          </div>
        </div>
        <Notice v-if="cleanupSummary" severity="info" variant="compact" class="cleanup-result">
          {{ cleanupSummary }}
        </Notice>

        <div class="danger-row">
          <div class="danger-main">
            <div class="field-label">清除全部运行记录与产物</div>
            <div class="hint">
              永久删除全部已结束的运行及其截图 / 录屏 / 日志 / 报告；脚本与设置不受影响，进行中的运行不会被删除。
            </div>
          </div>
          <div class="danger-controls">
            <el-button type="danger" size="small" :loading="clearingRuns" @click="clearAllRuns">
              清除全部
            </el-button>
          </div>
        </div>

        <div class="danger-row">
          <div class="danger-main">
            <div class="field-label">恢复默认设置</div>
            <div class="hint">
              清空配置文件里的覆盖值，所有设置回到代码默认值；脚本、运行记录与产物不受影响。
            </div>
          </div>
          <div class="danger-controls">
            <el-button type="danger" size="small" :loading="resetPending" @click="resetSettings">
              恢复默认
            </el-button>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>