<script setup lang="ts">
import { computed, ref } from 'vue'

import { formatDateTime, formatDuration, type Tone } from '@/lib/format'
import AppTabs from '@/components/AppTabs.vue'
import type { AppTabItem } from '@/components/appTabs'
import Notice from '@/components/Notice.vue'
import StatusTag from '@/components/StatusTag.vue'

import { isoToMs } from './lib/buckets'
import { formatTimeMs, highlightParts, stepErrorText, timelineEventView } from './lib/format'
import { buildSnapshotGroups } from './lib/snapshot'
import {
  LAYER_STATE_LABEL,
  SELECTION_KIND_LABEL,
  type DetailTabKey,
  type RunTimeline,
  type TimelineLayerName,
  type TimelineStep,
} from './types'
import TimelineDetailOverview from './TimelineDetailOverview.vue'

const props = withDefaults(
  defineProps<{
    data: RunTimeline
    selectedStep?: TimelineStep | null
    canClear?: boolean
    refreshing?: boolean
    networkHost: string
    networkResult: string
    logcatQ: string
  }>(),
  { selectedStep: null, canClear: false, refreshing: false },
)

const emit = defineEmits<{
  (e: 'network-filter', payload: { host?: string; result?: string; cursor?: string | null }): void
  (e: 'logcat-filter', payload: { q?: string; cursor?: string | null }): void
  (e: 'clear-selection'): void
}>()

const activeTab = ref<DetailTabKey>('overview')
const hostInput = ref(props.networkHost)
const resultInput = ref(props.networkResult)
const logcatInput = ref(props.logcatQ)

const layerNote = (key: TimelineLayerName): string => {
  const layer = props.data.layers[key]
  if (!layer || layer.state === 'available') return ''
  const base = LAYER_STATE_LABEL[layer.state]
  return layer.state === 'failed' && layer.reason ? `${base}：${layer.reason}` : base
}

const snapshot = computed(() => props.data.evidence.device_state.snapshot)
const changes = computed(() => props.data.evidence.device_state.changes)
const network = computed(() => props.data.evidence.network)
const logcat = computed(() => props.data.evidence.logcat)
const screenshots = computed(() => props.data.evidence.screenshots)
const events = computed(() => props.data.evidence.events)
const eventViews = computed(() =>
  events.value.map((item) => ({ ts: String(item.ts ?? ''), ...timelineEventView(item) })),
)

const tabItems = computed<AppTabItem[]>(() => [
  { key: 'overview', label: '概览' },
  { key: 'logcat', label: 'logcat', count: logcat.value.total },
  { key: 'network', label: '连接记录', count: network.value.total },
  { key: 'screenshots', label: '截图', count: screenshots.value.length },
  { key: 'device', label: '设备状态' },
  { key: 'events', label: '运行事件', count: events.value.length },
])

function stepTone(status: string): Tone {
  if (status === 'passed') return 'green'
  if (status === 'failed' || status === 'error') return 'red'
  if (status === 'skipped') return 'amber'
  return 'gray'
}
function stepStatusLabel(status: string): string {
  return ({ passed: '通过', failed: '失败', error: '错误', skipped: '跳过' } as Record<string, string>)[status] ?? status
}

const windowMs = computed(() => {
  const start = isoToMs(props.data.selection.start)
  const end = isoToMs(props.data.selection.end)
  return start !== null && end !== null ? Math.max(0, end - start) : 0
})
const errorText = computed(() => stepErrorText(props.selectedStep?.error))
const snapshotGroups = computed(() => buildSnapshotGroups(snapshot.value))

function applyNetworkFilters(): void {
  emit('network-filter', {
    host: hostInput.value.trim() || undefined,
    result: resultInput.value.trim() || undefined,
    cursor: null,
  })
}

function applyLogcatQuery(): void {
  emit('logcat-filter', { q: logcatInput.value.trim() || undefined, cursor: null })
}

function moreLabel(page: { total: number; items: unknown[] }): string {
  const remaining = Math.max(0, page.total - page.items.length)
  return remaining > 0 ? `还有 ${remaining} 条，点击加载更多` : ''
}
</script>

<template>
  <section class="card tl-detail" aria-label="节点与窗口详情">
    <div class="tl-detail-head">
      <div class="tl-detail-head-top">
        <div class="tl-detail-title-wrap">
          <template v-if="selectedStep">
            <StatusTag :tone="stepTone(selectedStep.status)">{{ stepStatusLabel(selectedStep.status) }}</StatusTag>
            <h2 class="tl-detail-title">{{ selectedStep.name }}</h2>
            <span class="tl-type-chip">{{ selectedStep.type || 'node' }}</span>
            <span class="code-text muted tl-detail-stepid">{{ selectedStep.step_id }}</span>
          </template>
          <template v-else>
            <h2 class="tl-detail-title">{{ data.selection.kind === 'full' ? '整段运行详情' : '窗口内发生的事' }}</h2>
            <StatusTag tone="gray">{{ SELECTION_KIND_LABEL[data.selection.kind] }}</StatusTag>
          </template>
        </div>
        <div class="tl-detail-head-actions">
          <span v-if="refreshing" class="hint">更新中…</span>
          <el-button v-if="canClear" size="small" @click="emit('clear-selection')">回到整段</el-button>
        </div>
      </div>

      <div class="tl-detail-times">
        <span class="code-text tl-detail-range">
          {{ formatTimeMs(data.selection.start) }} ~ {{ formatTimeMs(data.selection.end) }}
        </span>
        <span class="muted">窗口 {{ formatDuration(windowMs) }}</span>
        <template v-if="selectedStep">
          <span class="tl-detail-sep">·</span>
          <span>执行 {{ formatDuration(selectedStep.duration_ms) }}</span>
        </template>
        <template v-if="selectedStep?.timing">
          <span class="tl-detail-sep">·</span>
          <span class="muted">
            前置等待 {{ formatDuration(selectedStep.timing.before_wait_ms) }} + 执行 {{ formatDuration(selectedStep.timing.exec_ms) }} + 后置停顿 {{ formatDuration(selectedStep.timing.after_wait_ms) }}
          </span>
        </template>
        <StatusTag v-if="data.selection.clipped" tone="amber">已按运行范围裁剪</StatusTag>
      </div>

      <Notice
        v-if="errorText"
        severity="danger"
        variant="compact"
        class="tl-detail-error"
        :title="errorText"
      />
    </div>

    <div class="tl-detail-tabbar">
      <AppTabs v-model="activeTab" variant="plain" :items="tabItems" aria-label="窗口证据分类" />
    </div>

    <div class="card-body tl-detail-body">
      <!-- 概览：一屏看完窗口内发生了什么 -->
      <div v-if="activeTab === 'overview'" class="tl-pane">
        <TimelineDetailOverview
          :data="data"
          :selected-step="selectedStep"
          @switch-tab="activeTab = $event"
        />
      </div>

      <!-- logcat -->
      <div v-else-if="activeTab === 'logcat'" class="tl-pane">
        <p v-if="layerNote('logcat')" class="hint">{{ layerNote('logcat') }}</p>
        <p v-if="logcat.coverage === 'full'" class="hint">旧运行无接收时间索引：展示整份原始 logcat，不按时区假设裁剪窗口。</p>
        <div class="tl-filter-row">
          <el-input v-model="logcatInput" size="small" placeholder="搜索并高亮日志" clearable @keyup.enter="applyLogcatQuery" @clear="applyLogcatQuery" />
          <el-button size="small" type="primary" @click="applyLogcatQuery">搜索</el-button>
        </div>
        <div class="tl-logcat">
          <div v-for="(item, index) in logcat.items" :key="`${item.line ?? index}`" class="tl-log-line" :class="{ match: item.match }">
            <span v-if="item.ts" class="code-text tl-log-ts">{{ formatTimeMs(String(item.ts)) }}</span>
            <span class="tl-log-text"><template v-for="(part, pi) in highlightParts(String(item.raw ?? ''), logcat.q || '')" :key="pi"><mark v-if="part.match">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></span>
          </div>
          <p v-if="logcat.items.length === 0" class="tl-log-empty">该窗口内没有匹配的日志。</p>
        </div>
        <button v-if="logcat.next_cursor" type="button" class="tl-more" @click="emit('logcat-filter', { q: logcatInput.trim() || undefined, cursor: logcat.next_cursor })">
          {{ moreLabel(logcat) }}
        </button>
      </div>

      <!-- 连接记录 -->
      <div v-else-if="activeTab === 'network'" class="tl-pane">
        <p v-if="layerNote('network')" class="hint">{{ layerNote('network') }}</p>
        <p class="hint">域名连接模式：仅含主机、端口、协议、连接结果与耗时；HTTPS 不含方法、路径、状态或正文。</p>
        <div class="tl-filter-row">
          <el-input v-model="hostInput" size="small" placeholder="按主机筛选" clearable @keyup.enter="applyNetworkFilters" @clear="applyNetworkFilters" />
          <el-input v-model="resultInput" size="small" placeholder="按结果筛选" clearable @keyup.enter="applyNetworkFilters" @clear="applyNetworkFilters" />
          <el-button size="small" type="primary" @click="applyNetworkFilters">筛选</el-button>
        </div>
        <el-table :data="network.items" size="small" row-key="line">
          <el-table-column label="时间" width="114">
            <template #default="{ row }"><span class="code-text small">{{ formatTimeMs(row.ts) }}</span></template>
          </el-table-column>
          <el-table-column label="主机" min-width="160">
            <template #default="{ row }"><span class="code-text">{{ row.host || '—' }}</span></template>
          </el-table-column>
          <el-table-column label="端口" width="70"><template #default="{ row }">{{ row.port ?? '—' }}</template></el-table-column>
          <el-table-column label="协议" width="70"><template #default="{ row }">{{ row.scheme || '—' }}</template></el-table-column>
          <el-table-column label="结果" min-width="100"><template #default="{ row }">{{ row.result || '—' }}</template></el-table-column>
          <el-table-column label="耗时" width="90">
            <template #default="{ row }">{{ row.duration_ms == null ? '—' : `${row.duration_ms} ms` }}</template>
          </el-table-column>
        </el-table>
        <button v-if="network.next_cursor" type="button" class="tl-more" @click="emit('network-filter', { host: hostInput.trim() || undefined, result: resultInput.trim() || undefined, cursor: network.next_cursor })">
          {{ moreLabel(network) }}
        </button>
      </div>

      <!-- 截图 -->
      <div v-else-if="activeTab === 'screenshots'" class="tl-pane">
        <p v-if="layerNote('screenshots')" class="hint">{{ layerNote('screenshots') }}</p>
        <div v-if="screenshots.length > 0" class="tl-shot-grid">
          <figure v-for="(shot, index) in screenshots" :key="`${shot.artifact_id ?? index}`" class="tl-shot">
            <a :href="shot.url" target="_blank" rel="noopener">
              <img :src="shot.url" :alt="shot.name || '截图'" loading="lazy" />
            </a>
            <figcaption>
              <span class="code-text">{{ formatTimeMs(shot.ts) }}</span>
              <span>{{ shot.name || '截图' }}</span>
              <span v-if="shot.step_id" class="muted">{{ shot.step_id }}<template v-if="shot.approx"> · 近似时间</template></span>
            </figcaption>
          </figure>
        </div>
        <p v-else class="muted">所选时间窗内没有截图。</p>
      </div>

      <!-- 设备状态：先列窗口内变化，再看起点快照 -->
      <div v-else-if="activeTab === 'device'" class="tl-pane">
        <p v-if="layerNote('device_state')" class="hint">{{ layerNote('device_state') }}</p>
        <div class="tl-changes">
          <div class="tl-section-title">窗口内状态变化（{{ changes.length }} 条）</div>
          <div v-if="changes.length > 0" class="tl-events-compact">
            <div v-for="(item, index) in changes" :key="`${item.ts ?? index}`" class="tl-change-row">
              <span class="code-text muted">{{ formatTimeMs(item.ts) }}</span>
              <span>{{ item.text || item.trigger || '状态变化' }}</span>
            </div>
          </div>
          <p v-else class="hint tl-change-empty">当前窗口内没有状态变化记录。</p>
        </div>

        <template v-if="snapshot">
          <div class="tl-section-title">窗口起点快照</div>
          <div class="tl-snapshot-meta">
            <span>样本时间 <strong class="code-text">{{ formatDateTime(snapshot.sample_ts) }}</strong></span>
            <span>距窗口起点 <strong>{{ formatDuration(snapshot.age_ms ?? 0) }}</strong></span>
            <StatusTag v-if="!snapshot.in_window" tone="amber">窗口前最近样本</StatusTag>
          </div>
          <div v-if="snapshotGroups.length > 0" class="tl-snapshot-grid">
            <section v-for="group in snapshotGroups" :key="group.title" class="tl-snapshot-card">
              <h4>{{ group.title }}</h4>
              <table class="tl-kv-table">
                <tbody>
                  <tr v-for="field in group.fields" :key="field.label">
                    <th scope="row">{{ field.label }}</th>
                    <td>{{ field.value }}</td>
                  </tr>
                </tbody>
              </table>
            </section>
          </div>
          <details v-if="snapshot" class="tl-raw-details">
            <summary>原始快照（JSON）</summary>
            <pre class="tl-pre">{{ JSON.stringify(snapshot, null, 2) }}</pre>
          </details>
        </template>
        <p v-else class="muted">当前窗口没有设备状态样本。</p>
      </div>

      <!-- 运行事件：标签 + 可读摘要 -->
      <div v-else class="tl-pane">
        <p v-if="layerNote('events')" class="hint">{{ layerNote('events') }}</p>
        <div v-if="eventViews.length > 0" class="tl-events">
          <div v-for="(ev, index) in eventViews" :key="index" class="tl-event-row" :title="ev.rawText">
            <span class="code-text muted">{{ formatTimeMs(ev.ts) }}</span>
            <StatusTag :tone="ev.tone">{{ ev.label }}</StatusTag>
            <span class="tl-event-text">{{ ev.summary }}</span>
          </div>
        </div>
        <p v-else class="muted">所选时间窗内没有运行事件。</p>
      </div>
    </div>
  </section>
</template>
