<script setup lang="ts">
// 录制 master-detail（/recorder 与 /recorder/:id 共用）：
// 左 264px 草稿卡列表（全部/草稿/已转换 + 筛选） + 右侧详情面板；未选中显示空态。
// 录制中/暂停中的录制点击后进入 /recorder/:id 的会话态（全屏），停止后回到本布局。
import { ElMessage, ElMessageBox } from 'element-plus'
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { describeApiError } from '@/api/client'
import { useBulkDeleteRecordings, useRecording, useRecordings } from '@/api/recordings'
import { useDevices } from '@/api/devices'
import type { Recording, RecordingMode, RecordingStatus } from '@/types/api'
import Notice from '@/components/Notice.vue'
import SignalIcon from '@/components/SignalIcon.vue'
import StatusTag from '@/components/StatusTag.vue'
import AppTabs from '@/components/AppTabs.vue'
import type { AppTabItem } from '@/components/appTabs'

import CreateRecordingDialog from './CreateRecordingDialog.vue'
import RecorderDetailPane from './RecorderDetailPane.vue'
import RecordingSessionHost from './RecordingSessionHost.vue'
import { notifyBulkDeleteResult } from '@/lib/bulk'
import {
  recordingDateLabel,
  recordingDurationShort,
  recordingPageMeta,
  recordingRowState,
} from './lib/recordingState'

const props = withDefaults(
  defineProps<{
    /** /recorder/:id 深链时传入；/recorder 为空，选中项只在本地保留。 */
    recordingId?: string | null
  }>(),
  { recordingId: null },
)

const route = useRoute()
const router = useRouter()

type TabKey = 'all' | 'draft' | 'converted'
const tab = ref<TabKey>('all')
const modeFilter = ref<'all' | RecordingMode>('all')
const statusFilter = ref<'all' | RecordingStatus>('all')
const filterOpen = ref(false)
const createOpen = ref(false)
const managing = ref(false)
const selectedIds = ref<string[]>([])
const localSelectedId = ref<string | null>(null)

const selectedId = computed(() => props.recordingId ?? localSelectedId.value)
const listQuery = useRecordings(() => ({ limit: 200 }), { refetchInterval: 5000 })
const bulkDeleteMutation = useBulkDeleteRecordings()
const devicesQuery = useDevices({ refetchInterval: false, suppressError: true })
const selectedQuery = useRecording(computed(() => selectedId.value ?? undefined))

const allItems = computed(() => listQuery.data.value?.items ?? [])
const total = computed(() => listQuery.data.value?.total ?? 0)
const pageMeta = computed(() => recordingPageMeta(allItems.value))
const selectedRecording = computed(() => selectedQuery.data.value)
/** 首帧/深链加载期间先用列表行状态判断是否进会话态，避免详情布局闪一下。 */
const selectedListStatus = computed(
  () => allItems.value.find((item) => item.id === selectedId.value)?.status,
)
const sessionActive = computed(() => {
  const status =
    selectedRecording.value?.status ??
    (selectedQuery.isLoading.value ? selectedListStatus.value : undefined)
  return Boolean(selectedId.value) && (status === 'recording' || status === 'paused')
})

const deviceNames = computed(() => {
  const map = new Map<string, string>()
  for (const device of devicesQuery.data.value ?? []) {
    map.set(device.serial, [device.brand, device.model].filter(Boolean).join(' ') || device.serial)
  }
  return map
})

const counts = computed(() => ({
  all: allItems.value.length,
  draft: allItems.value.filter((item) => !item.script_id && item.status === 'stopped').length,
  converted: allItems.value.filter((item) => Boolean(item.script_id)).length,
}))

const tabs = computed<AppTabItem[]>(() => [
  { key: 'all', label: '全部', count: counts.value.all },
  { key: 'draft', label: '草稿', count: counts.value.draft },
  { key: 'converted', label: '已转换', count: counts.value.converted },
])

const filteredItems = computed(() => {
  return allItems.value.filter((item) => {
    if (tab.value === 'draft' && (item.script_id || item.status !== 'stopped')) return false
    if (tab.value === 'converted' && !item.script_id) return false
    if (modeFilter.value !== 'all' && item.mode !== modeFilter.value) return false
    if (statusFilter.value !== 'all' && item.status !== statusFilter.value) return false
    return true
  })
})

const hasActiveFilter = computed(
  () => modeFilter.value !== 'all' || statusFilter.value !== 'all',
)
const selectedSet = computed(() => new Set(selectedIds.value))

const emptyListText = computed(() => {
  if (allItems.value.length === 0) {
    return listQuery.isLoading.value ? '正在加载录制草稿…' : '还没有录制草稿，点击右上角「新建录制」开始。'
  }
  if (tab.value === 'draft') return '没有未转换的草稿；切到「已转换」查看已生成脚本的录制。'
  if (tab.value === 'converted') return '还没有转换过的录制；停止录制后可「转为脚本」。'
  return '没有匹配当前筛选的录制，调整筛选条件。'
})

function deviceText(item: Recording): string {
  return deviceNames.value.get(item.serial) || item.serial || '—'
}

function itemState(item: Recording) {
  return recordingRowState(item)
}

/** 装饰性波形：由 id/事件数确定，仅用于 mockup 的卡片刻度（不对应真实事件分布）。 */
function waveHeight(item: Recording, index: number): string {
  let hash = 0
  const key = `${item.id}:${index}`
  for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) % 997
  const base = 4 + (hash % 9)
  const boost = index % 5 === 0 ? 3 : 0
  return `${Math.min(17, base + boost)}px`
}

function selectItem(item: Recording): void {
  if (managing.value) {
    toggleSelected(item.id)
    return
  }
  if (item.status === 'recording' || item.status === 'paused') {
    void router.push(`/recorder/${item.id}`)
    return
  }
  if (props.recordingId) {
    void router.replace(`/recorder/${item.id}`)
    return
  }
  localSelectedId.value = item.id
}

function onRowKey(event: KeyboardEvent, item: Recording): void {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    selectItem(item)
  }
}

function toggleSelected(id: string): void {
  const next = new Set(selectedIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  selectedIds.value = [...next]
}

function toggleManaging(): void {
  managing.value = !managing.value
  if (!managing.value) selectedIds.value = []
}

function selectAllVisible(): void {
  selectedIds.value = filteredItems.value.filter((item) => item.status === 'stopped').map((item) => item.id)
}

async function bulkDelete(): Promise<void> {
  const ids = selectedIds.value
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
    selectedIds.value = []
    managing.value = false
    await listQuery.refetch()
  } catch {
    // 全局错误提示
  }
}

function resetFilters(): void {
  modeFilter.value = 'all'
  statusFilter.value = 'all'
  filterOpen.value = false
}

function goList(): void {
  void router.push('/recorder')
}

function onDeleted(deletedId: string): void {
  if (props.recordingId) {
    void router.replace('/recorder')
  } else if (localSelectedId.value === deletedId) {
    localSelectedId.value = null
  }
  void listQuery.refetch()
}

function onCreated(recording: Recording): void {
  createOpen.value = false
  void listQuery.refetch()
  if (recording.status === 'recording' || recording.status === 'paused') {
    void router.push(`/recorder/${recording.id}`)
    return
  }
  if (props.recordingId) void router.replace(`/recorder/${recording.id}`)
  else localSelectedId.value = recording.id
}

function openPhysicalFromQuery(): void {
  if (route.query.new !== 'physical') return
  createOpen.value = true
  const nextQuery = { ...route.query }
  delete nextQuery.new
  void router.replace({ path: route.path, query: nextQuery })
}

watch(() => route.query.new, () => openPhysicalFromQuery(), { immediate: true })

// 切换路由参数（/recorder/:id → 另一条）时退出多选/清理本地选择。
watch(
  () => props.recordingId,
  (value) => {
    selectedIds.value = []
    managing.value = false
    if (value) localSelectedId.value = null
  },
)

function setTab(value: string): void {
  tab.value = value as TabKey
  selectedIds.value = []
}

watch(tab, () => {
  selectedIds.value = []
})

// 选中的录制不存在于当前列表时（分页/筛选），仍由详情面板自行取数。
</script>

<template>
  <RecordingSessionHost
    v-if="sessionActive && selectedId"
    :key="selectedId"
    :recording-id="selectedId"
    @back="goList"
  />

  <div v-else class="recorder-page">
    <header class="rec-pagehead">
      <div class="rec-pagehead-main">
        <div class="rec-pagehead-title">
          <h1>录制</h1>
          <span v-if="total > 0" class="rec-total">{{ total }}</span>
        </div>
        <p class="rec-pagehead-meta">{{ pageMeta }}</p>
      </div>
      <div class="rec-pagehead-actions">
        <el-popover v-model:visible="filterOpen" placement="bottom-end" :width="230" trigger="click">
          <template #reference>
            <el-button size="small" :class="{ 'is-on': hasActiveFilter }">
              <SignalIcon name="filter" :size="12" />
              筛选
              <span v-if="hasActiveFilter" class="rec-filter-dot" />
            </el-button>
          </template>
          <div class="rec-filter">
            <label class="rec-filter-row">
              <span>模式</span>
              <el-select v-model="modeFilter" size="small" style="width: 120px">
                <el-option label="全部模式" value="all" />
                <el-option label="镜像录制" value="web" />
                <el-option label="真机录制" value="physical" />
              </el-select>
            </label>
            <label class="rec-filter-row">
              <span>状态</span>
              <el-select v-model="statusFilter" size="small" style="width: 120px">
                <el-option label="全部状态" value="all" />
                <el-option label="录制中" value="recording" />
                <el-option label="已暂停" value="paused" />
                <el-option label="已停止" value="stopped" />
              </el-select>
            </label>
            <div class="rec-filter-actions">
              <el-button size="small" text @click="resetFilters">重置</el-button>
            </div>
          </div>
        </el-popover>
        <el-button size="small" type="primary" @click="createOpen = true">
          <SignalIcon name="plus" :size="12" />
          新建录制
        </el-button>
      </div>
    </header>

    <Notice v-if="listQuery.isError.value" severity="danger" title="录制列表加载失败" variant="compact">
      <div class="row wrap">
        <span>{{ describeApiError(listQuery.error.value) }}</span>
        <el-button size="small" @click="listQuery.refetch()">重试</el-button>
      </div>
    </Notice>

    <div class="rec-body">
      <aside class="rec-list" aria-label="录制草稿列表">
        <div class="rec-list-head">
          <AppTabs
            :model-value="tab"
            :items="tabs"
            aria-label="录制筛选"
            @update:model-value="setTab"
          />
          <span class="spacer" />
          <button
            type="button"
            class="rec-list-tool"
            :class="{ 'is-on': managing }"
            title="批量删除"
            aria-label="批量删除"
            @click="toggleManaging"
          >
            <SignalIcon name="trash" :size="13" />
          </button>
        </div>

        <div v-if="managing" class="rec-manage-bar">
          <strong>已选 {{ selectedIds.length }}</strong>
          <button type="button" class="rec-manage-link" @click="selectAllVisible">全选</button>
          <button type="button" class="rec-manage-link" @click="selectedIds = []">清空</button>
          <span class="spacer" />
          <el-button
            size="small"
            type="danger"
            :loading="bulkDeleteMutation.isPending.value"
            :disabled="selectedIds.length === 0"
            @click="bulkDelete"
          >
            删除选中
          </el-button>
        </div>

        <div v-if="filteredItems.length === 0" class="rec-list-empty">
          <SignalIcon name="record" :size="22" />
          <span>{{ emptyListText }}</span>
        </div>

        <div v-else class="rec-list-scroll">
          <div
            v-for="item in filteredItems"
            :key="item.id"
            class="recrow"
            :class="{ 'is-active': item.id === selectedId, 'is-managing': managing }"
            role="button"
            tabindex="0"
            :aria-current="item.id === selectedId ? 'true' : undefined"
            @click="selectItem(item)"
            @keydown="onRowKey($event, item)"
          >
            <el-checkbox
              v-if="managing"
              class="recrow-check"
              :model-value="selectedSet.has(item.id)"
              :disabled="item.status !== 'stopped'"
              @click.stop
              @change="toggleSelected(item.id)"
            />
            <div class="rtop">
              <span class="rname">{{ item.name || item.id }}</span>
              <StatusTag :tone="itemState(item).tone">{{ itemState(item).label }}</StatusTag>
            </div>
            <div class="recrow-mid">
              <div class="recwave" aria-hidden="true">
                <i v-for="bar in 16" :key="bar" :style="{ height: waveHeight(item, bar) }" />
              </div>
              <span class="rmeta">
                <span>{{ item.event_count ?? 0 }} 事件</span>
                <span>{{ recordingDurationShort(item) }}</span>
              </span>
            </div>
            <div class="rmeta recrow-foot">
              <span>{{ recordingDateLabel(item.started_at ?? item.created_at) }}</span>
              <span>{{ deviceText(item) }}</span>
              <span>{{ item.mode === 'physical' ? '真机录制' : '镜像录制' }}</span>
            </div>
          </div>
        </div>

        <div v-if="total > allItems.length" class="rec-list-foot">
          显示最近 {{ allItems.length }} / {{ total }} 条
        </div>
      </aside>

      <div class="rec-pane">
        <RecorderDetailPane
          v-if="selectedId"
          :key="selectedId"
          :recording-id="selectedId"
          @deleted="onDeleted"
        />
        <div v-else class="rec-empty">
          <span class="rec-empty-icon"><SignalIcon name="record" :size="26" /></span>
          <strong>选择一段录制</strong>
          <span>左侧草稿列表可查看事件、回放录屏并转为脚本；录制中的条目会进入会话态。</span>
          <el-button size="small" @click="createOpen = true">
            <SignalIcon name="plus" :size="12" />
            新建录制
          </el-button>
        </div>
      </div>
    </div>

    <CreateRecordingDialog :open="createOpen" mode="physical" @close="createOpen = false" @created="onCreated" />
  </div>
</template>

<style scoped>
.recorder-page {
  display: flex;
  flex-direction: column;
  gap: 8px;
  height: calc(100vh - var(--top) - var(--status) - 44px);
  min-height: 560px;
  min-width: 0;
}

.rec-pagehead {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
  flex: none;
  flex-wrap: wrap;
  padding: 2px 0 4px;
}

.rec-pagehead-main {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}

.rec-pagehead-title {
  display: flex;
  align-items: center;
  gap: 7px;
}

.rec-pagehead-title h1 {
  margin: 0;
  color: var(--ink);
  font-size: 21px;
  font-weight: 650;
  letter-spacing: 0.1px;
}

.rec-total {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 6px;
  border-radius: 9px;
  background: var(--panel-3);
  color: var(--muted);
  font-family: var(--mono);
  font-size: 10px;
}

.rec-pagehead-meta {
  margin: 0;
  overflow: hidden;
  color: var(--muted);
  font-size: 11.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rec-pagehead-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}

.rec-pagehead-actions :deep(.signal-ic) {
  margin-right: 4px;
  vertical-align: -2px;
}

.rec-filter-dot {
  width: 5px;
  height: 5px;
  margin-left: 4px;
  border-radius: 50%;
  background: var(--accent);
}

.rec-filter {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.rec-filter-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  color: var(--muted);
  font-size: 11px;
}

.rec-filter-actions {
  display: flex;
  justify-content: flex-end;
}

.rec-body {
  display: grid;
  grid-template-columns: 264px minmax(0, 1fr);
  flex: 1;
  min-height: 0;
  overflow: hidden;
  border-top: 1px solid var(--line);
  background: var(--panel);
}

.rec-list {
  display: flex;
  min-height: 0;
  flex-direction: column;
  background: var(--panel);
}

.rec-list-head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
  padding: 7px 8px;
  border-bottom: 1px solid var(--line);
}

.rec-list-head .spacer {
  flex: 1;
}

.rec-list-head :deep(.app-tabs--segmented .app-tabs__tab) {
  padding: 0 7px;
  font-size: 10.5px;
}

.rec-list-tool {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--muted-2);
  cursor: pointer;
}

.rec-list-tool:hover,
.rec-list-tool.is-on {
  border-color: var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent);
}

.rec-manage-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  flex-wrap: wrap;
  padding: 5px 9px;
  border-bottom: 1px solid var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 10.5px;
}

.rec-manage-bar .spacer {
  flex: 1;
}

.rec-manage-bar strong {
  font-weight: 600;
}

.rec-manage-link {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--accent);
  font-size: 10.5px;
  text-decoration: underline;
  cursor: pointer;
}

.rec-list-empty {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 28px 14px;
  color: var(--muted-2);
  font-size: 11px;
  line-height: 1.6;
  text-align: center;
}

.rec-list-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.recrow {
  display: flex;
  flex-direction: column;
  gap: 7px;
  align-items: stretch;
  width: 100%;
  padding: 9px 10px;
  border: 1px solid transparent;
  border-radius: 9px;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
  outline: none;
  transition:
    background var(--d1) var(--ease-out),
    border-color var(--d1) var(--ease-out);
}

.recrow:hover {
  background: var(--panel-2);
}

.recrow.is-active {
  border-color: var(--accent-line);
  background: var(--panel-2);
}

.recrow:focus-visible {
  box-shadow: inset 0 0 0 1px var(--accent);
}

.recrow-check {
  align-self: flex-start;
  height: 16px;
}

.rtop {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.rname {
  overflow: hidden;
  color: var(--muted);
  font-size: 12.5px;
  font-weight: 550;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.recrow.is-active .rname {
  color: var(--ink);
}

.recrow-mid {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.recwave {
  display: flex;
  align-items: flex-end;
  gap: 2px;
  height: 18px;
  opacity: 0.7;
}

.recwave i {
  display: block;
  width: 2px;
  border-radius: 1px;
  background: var(--line-strong);
}

.recrow.is-active .recwave i {
  background: var(--accent-line);
}

.rmeta {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 9.5px;
  white-space: nowrap;
}

.recrow-foot {
  overflow: hidden;
  font-family: var(--font);
  font-size: 9.5px;
}

.recrow-foot span {
  overflow: hidden;
  text-overflow: ellipsis;
}

.rec-list-foot {
  flex: none;
  padding: 6px 9px;
  border-top: 1px solid var(--line-soft);
  color: var(--muted-2);
  font-size: 9.5px;
  text-align: center;
}

.rec-pane {
  display: flex;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
}

.rec-pane > :deep(.rec-detail) {
  flex: 1;
}

.rec-empty {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 9px;
  padding: 32px;
  color: var(--muted);
  font-size: 11.5px;
  line-height: 1.6;
  text-align: center;
}

.rec-empty-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 52px;
  height: 52px;
  border: 1px solid var(--line);
  border-radius: 14px;
  background: var(--panel-2);
  color: var(--muted-2);
}

.rec-empty strong {
  color: var(--ink);
  font-size: 13px;
  font-weight: 600;
}

.rec-empty span:not(.rec-empty-icon) {
  max-width: 320px;
}

@media (max-width: 900px) {
  .recorder-page {
    height: auto;
    min-height: 0;
  }

  .rec-body {
    grid-template-columns: minmax(0, 1fr);
    overflow: visible;
  }

  .rec-list {
    max-height: 300px;
    border-right: 0;
    border-bottom: 1px solid var(--line);
  }

  .rec-pane {
    min-height: 640px;
  }
}
</style>