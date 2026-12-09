<script setup lang="ts">
// 回收站抽屉（v0.3 软删除）：最近删除的脚本可恢复 / 永久删除 / 清空。
// 不加路由：列表页打开，关闭后由 mutations 的缓存失效自动刷新列表。
import { Delete } from '@element-plus/icons-vue'
import { useWindowSize } from '@vueuse/core'
import { ElMessage, ElMessageBox } from 'element-plus'
import { computed, ref } from 'vue'

import { describeApiError } from '@/api/client'
import {
  SCRIPT_TRASH_RETENTION_DAYS,
  useEmptyScriptTrash,
  usePurgeScript,
  useRestoreScript,
  useScriptTrash,
  type ScriptTrashItem,
} from '@/api/scripts'
import { formatRelative, sourceMeta } from '@/lib/format'
import type { Project, Script } from '@/types/api'
import EmptyState from '@/components/EmptyState.vue'
import Notice from '@/components/Notice.vue'
import StatusTag from '@/components/StatusTag.vue'

import { scriptMetaText } from './lib/scriptList'
import { projectTone } from './lib/projects'
import { trashEmptyFeedback, trashRemainingDays, trashRemainingLabel } from './lib/trash'

const props = defineProps<{
  open: boolean
  /** 项目注册表：回收站条目保留原归属，这里只用来显示名称 / 颜色。 */
  projects?: Project[]
}>()

const emit = defineEmits<{
  'update:open': [open: boolean]
  /** 恢复成功（脚本已回到 active 列表）。 */
  restored: [script: Script]
  /** 永久删除成功（单条或清空）。 */
  purged: []
}>()

const { width: windowWidth } = useWindowSize()
const drawerSize = computed(() => (windowWidth.value <= 900 ? '100%' : '560px'))

const projectById = computed(
  () => new Map((props.projects ?? []).map((project) => [project.id, project])),
)

function projectOf(item: ScriptTrashItem): Project | null {
  const id = item.project_id ?? null
  return id ? (projectById.value.get(id) ?? null) : null
}

const trashQuery = useScriptTrash(computed(() => ({ limit: 100 })), {
  enabled: computed(() => props.open),
})
const restoreMutation = useRestoreScript()
const purgeMutation = usePurgeScript()
const emptyMutation = useEmptyScriptTrash()

const items = computed<ScriptTrashItem[]>(() => trashQuery.data.value?.items ?? [])
const total = computed(() => trashQuery.data.value?.total ?? 0)
const retentionDays = computed(
  () => trashQuery.data.value?.retention_days ?? SCRIPT_TRASH_RETENTION_DAYS,
)
/** 单条操作用 key 做 loading，避免整行按钮同时转圈。 */
const busyKey = ref<string | null>(null)

function remainingText(item: ScriptTrashItem): string {
  return trashRemainingLabel(item.purge_at) ?? `保留 ${retentionDays.value} 天`
}

function remainingUrgent(item: ScriptTrashItem): boolean {
  const days = trashRemainingDays(item.purge_at)
  return days !== null && days <= 3
}

async function restore(item: ScriptTrashItem): Promise<void> {
  if (busyKey.value) return
  busyKey.value = `restore:${item.id}`
  try {
    const script = await restoreMutation.mutateAsync(item.id)
    ElMessage.success(`已恢复「${script.name || item.name || item.id}」`)
    emit('restored', script)
  } catch {
    // 全局错误提示（409：active 同 id 已存在）
  } finally {
    busyKey.value = null
  }
}

async function purge(item: ScriptTrashItem): Promise<void> {
  if (busyKey.value) return
  try {
    await ElMessageBox.confirm(
      `永久删除「${item.name || item.id}」？此操作不可恢复；仍被其他脚本引用时会删除失败。`,
      '永久删除脚本',
      { type: 'warning', confirmButtonText: '永久删除', cancelButtonText: '取消' },
    )
  } catch {
    return
  }
  busyKey.value = `purge:${item.id}`
  try {
    await purgeMutation.mutateAsync(item.id)
    ElMessage.success(`已永久删除「${item.name || item.id}」`)
    emit('purged')
  } catch {
    // 全局错误提示（409：仍被引用）
  } finally {
    busyKey.value = null
  }
}

async function emptyTrash(): Promise<void> {
  if (busyKey.value || items.value.length === 0) return
  try {
    await ElMessageBox.confirm(
      `清空回收站将永久删除 ${total.value} 个脚本，不可恢复；仍被其他脚本引用的条目会跳过并在结果中提示。`,
      '清空回收站',
      { type: 'warning', confirmButtonText: '永久删除全部', cancelButtonText: '取消' },
    )
  } catch {
    return
  }
  busyKey.value = 'empty'
  try {
    const result = await emptyMutation.mutateAsync()
    const failed = Array.isArray(result.failed) ? result.failed : []
    const feedback = trashEmptyFeedback(result.purged, failed.length)
    const failedHint =
      failed.length > 0
        ? `：${failed
            .slice(0, 3)
            .map((item) => item.id)
            .join('、')}${failed.length > 3 ? '…' : ''}`
        : ''
    ElMessage[feedback.tone](`${feedback.message}${failedHint}`)
    emit('purged')
  } catch {
    // 全局错误提示
  } finally {
    busyKey.value = null
  }
}
</script>

<template>
  <el-drawer
    class="trash-drawer"
    :model-value="open"
    title="回收站"
    :size="drawerSize"
    append-to-body
    @update:model-value="emit('update:open', $event)"
  >
    <div class="trash-body">
      <div class="trash-head">
        <span class="hint">删除的脚本保留 {{ retentionDays }} 天，过期后自动永久删除。</span>
        <span class="spacer" />
        <el-button
          size="small"
          type="danger"
          plain
          :loading="busyKey === 'empty'"
          :disabled="items.length === 0 || busyKey !== null"
          @click="emptyTrash"
        >
          清空回收站
        </el-button>
      </div>

      <Notice v-if="trashQuery.isError.value" severity="danger" title="回收站加载失败">
        <div class="row wrap">
          <span>{{ describeApiError(trashQuery.error.value) }}</span>
          <el-button size="small" @click="trashQuery.refetch()">重试</el-button>
        </div>
      </Notice>

      <div v-loading="trashQuery.isLoading.value" class="trash-list">
        <EmptyState
          v-if="!trashQuery.isLoading.value && items.length === 0"
          compact
          :icon="Delete"
          title="回收站是空的"
          description="删除的脚本会在这里保留 30 天，可随时恢复。"
        />
        <div v-for="item in items" :key="item.id" class="trash-item">
          <div class="trash-main">
            <div class="trash-title-row">
              <span class="trash-name" :title="item.name || item.id">{{ item.name || item.id }}</span>
              <StatusTag :tone="sourceMeta(item.source).tone">
                {{ sourceMeta(item.source).label }}
              </StatusTag>
              <StatusTag v-if="projectOf(item)" :tone="projectTone(projectOf(item))">
                {{ projectOf(item)?.name }}
              </StatusTag>
              <StatusTag v-if="item.enabled === false" tone="gray">已禁用</StatusTag>
            </div>
            <div class="trash-meta">
              <span>{{ scriptMetaText(item) }}</span>
              <span class="sep">·</span>
              <span :title="item.deleted_at ?? ''">删除于 {{ formatRelative(item.deleted_at) }}</span>
            </div>
          </div>
          <div class="trash-side">
            <span :class="['trash-remaining', { urgent: remainingUrgent(item) }]">
              {{ remainingText(item) }}
            </span>
            <div class="trash-actions">
              <el-button
                size="small"
                :loading="busyKey === `restore:${item.id}`"
                :disabled="busyKey !== null"
                @click="restore(item)"
              >
                恢复
              </el-button>
              <el-button
                size="small"
                type="danger"
                plain
                :loading="busyKey === `purge:${item.id}`"
                :disabled="busyKey !== null"
                @click="purge(item)"
              >
                永久删除
              </el-button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <template #footer>
      <div class="trash-foot">
        <span class="hint">
          共 {{ total }} 个已删除脚本
          <template v-if="items.length < total"> · 仅显示最近 {{ items.length }} 条</template>
        </span>
        <span class="spacer" />
        <el-button @click="emit('update:open', false)">关闭</el-button>
      </div>
    </template>
  </el-drawer>
</template>

<style scoped>
.trash-drawer :deep(.el-drawer__body) {
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.trash-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
  height: 100%;
}

.trash-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.trash-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.trash-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface);
}

.trash-main {
  flex: 1;
  min-width: 0;
}

.trash-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.trash-name {
  overflow: hidden;
  color: var(--ink);
  font-size: 12.5px;
  font-weight: 550;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.trash-meta {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  margin-top: 3px;
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 9.5px;
}

.trash-meta .sep {
  color: var(--line-2);
}

.trash-side {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  flex: none;
}

.trash-remaining {
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 9.5px;
  white-space: nowrap;
}

.trash-remaining.urgent {
  color: var(--amber);
}

.trash-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.trash-foot {
  display: flex;
  align-items: center;
  gap: 8px;
}

.trash-foot .spacer {
  flex: 1;
}
</style>
