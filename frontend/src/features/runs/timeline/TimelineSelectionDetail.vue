<script setup lang="ts">
import { computed, ref } from 'vue'

import { formatBytes, formatDateTime, formatDuration } from '@/lib/format'
import StatusTag from '@/components/StatusTag.vue'

import { LAYER_STATE_LABEL, type RunTimeline, type TimelineLayerName } from './types'

const props = defineProps<{
  data: RunTimeline
  networkHost: string
  networkResult: string
  logcatQ: string
}>()

const emit = defineEmits<{
  (e: 'network-filter', payload: { host?: string; result?: string; cursor?: string | null }): void
  (e: 'logcat-filter', payload: { q?: string; cursor?: string | null }): void
}>()

const activeTab = ref<'device' | 'network' | 'screenshots' | 'logcat' | 'events'>('device')
const hostInput = ref(props.networkHost)
const resultInput = ref(props.networkResult)
const logcatInput = ref(props.logcatQ)

const layerNote = (key: TimelineLayerName): string => {
  const layer = props.data.layers[key]
  if (!layer || layer.state === 'available') return ''
  return `${LAYER_STATE_LABEL[layer.state]}${layer.reason ? `：${layer.reason}` : ''}`
}

const snapshot = computed(() => props.data.evidence.device_state.snapshot)

interface SnapshotField {
  label: string
  value: string
}
interface SnapshotGroup {
  title: string
  fields: SnapshotField[]
}
interface FieldSpec {
  key: string
  label: string
  format?: (value: unknown) => string
}

function isRecordLike(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function plainText(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—'
  if (typeof value === 'boolean') return value ? '是' : '否'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '—'
  if (Array.isArray(value)) return value.map((item) => plainText(item)).join('、')
  if (isRecordLike(value)) return JSON.stringify(value)
  return String(value)
}

function kbText(value: unknown): string {
  const number = Number(value)
  return Number.isFinite(number) ? formatBytes(number * 1024) : plainText(value)
}

function pctText(value: unknown): string {
  const number = Number(value)
  return Number.isFinite(number) ? `${Math.round(number * 10) / 10}%` : plainText(value)
}

function fpsText(value: unknown): string {
  const number = Number(value)
  return Number.isFinite(number) ? `${number.toFixed(1)} fps` : plainText(value)
}

function tempText(value: unknown): string {
  const number = Number(value)
  return Number.isFinite(number) ? `${number.toFixed(1)} ℃` : plainText(value)
}

function chargingText(value: unknown): string {
  if (value === true) return '充电中'
  if (value === false) return '未充电'
  return plainText(value)
}

function onOffText(value: unknown): string {
  if (value === true) return '开启'
  if (value === false) return '关闭'
  return plainText(value)
}

function networkTypeText(value: unknown): string {
  const map: Record<string, string> = {
    wifi: 'Wi-Fi',
    mobile: '移动网络',
    ethernet: '以太网',
    vpn: 'VPN',
    other: '其他',
    none: '无',
  }
  const key = String(value ?? '')
  return map[key] ?? plainText(value)
}

function proxyText(value: unknown): string {
  if (value === null || value === undefined || value === '' || value === 'none') return '无'
  return plainText(value)
}

function buildFields(source: unknown, specs: FieldSpec[]): SnapshotField[] {
  if (!isRecordLike(source)) return []
  const fields: SnapshotField[] = []
  const known = new Set<string>()
  for (const spec of specs) {
    known.add(spec.key)
    if (!(spec.key in source)) continue
    const raw = source[spec.key]
    fields.push({ label: spec.label, value: spec.format ? spec.format(raw) : plainText(raw) })
  }
  // 未知字段也展示，避免后端新增信息被静默丢掉。
  for (const [key, raw] of Object.entries(source)) {
    if (known.has(key)) continue
    fields.push({ label: key, value: plainText(raw) })
  }
  return fields
}

const DEVICE_SPECS: FieldSpec[] = [
  { key: 'model', label: '设备型号' },
  { key: 'android', label: 'Android 版本' },
  { key: 'sdk', label: 'SDK 版本' },
  { key: 'brand', label: '品牌' },
  { key: 'abi', label: 'CPU 架构' },
  { key: 'resolution', label: '分辨率' },
]
const APP_SPECS: FieldSpec[] = [
  { key: 'package', label: '前台包名' },
  { key: 'pss_kb', label: 'PSS 内存', format: kbText },
  { key: 'rss_kb', label: 'RSS 内存', format: kbText },
  { key: 'fps', label: '当前帧率', format: fpsText },
  { key: 'fps_avg', label: '平均帧率', format: fpsText },
  { key: 'janky_pct', label: '卡顿率', format: pctText },
]
const BATTERY_SPECS: FieldSpec[] = [
  { key: 'level', label: '电量', format: pctText },
  { key: 'charging', label: '充电状态', format: chargingText },
  { key: 'temperature_c', label: '电池温度', format: tempText },
  { key: 'health', label: '电池健康', format: plainText },
  { key: 'voltage', label: '电压', format: plainText },
]
const STORAGE_SPECS: FieldSpec[] = [
  { key: 'use_pct', label: '使用率', format: pctText },
  { key: 'used_kb', label: '已用空间', format: kbText },
  { key: 'free_kb', label: '可用空间', format: kbText },
  { key: 'total_kb', label: '总容量', format: kbText },
]
const NETWORK_SPECS: FieldSpec[] = [
  { key: 'type', label: '网络类型', format: networkTypeText },
  { key: 'airplane', label: '飞行模式', format: onOffText },
  { key: 'mobile_data', label: '移动数据', format: onOffText },
  { key: 'proxy', label: '代理', format: proxyText },
]

const snapshotGroups = computed<SnapshotGroup[]>(() => {
  const data = snapshot.value
  if (!data) return []
  const groups: SnapshotGroup[] = [
    { title: '设备', fields: buildFields(data.device, DEVICE_SPECS) },
    { title: '应用', fields: buildFields(data.app, APP_SPECS) },
    { title: '电池', fields: buildFields(data.battery, BATTERY_SPECS) },
    { title: '存储', fields: buildFields(data.storage, STORAGE_SPECS) },
    { title: '网络', fields: buildFields(data.network, NETWORK_SPECS) },
  ]
  return groups.filter((group) => group.fields.length > 0)
})

const changes = computed(() => props.data.evidence.device_state.changes)
const network = computed(() => props.data.evidence.network)
const logcat = computed(() => props.data.evidence.logcat)
const screenshots = computed(() => props.data.evidence.screenshots)
const events = computed(() => props.data.evidence.events)

function highlightParts(text: string, query: string): Array<{ text: string; match: boolean }> {
  if (!query) return [{ text, match: false }]
  const lower = text.toLowerCase()
  const needle = query.toLowerCase()
  const out: Array<{ text: string; match: boolean }> = []
  let pos = 0
  for (;;) {
    const found = lower.indexOf(needle, pos)
    if (found < 0) break
    if (found > pos) out.push({ text: text.slice(pos, found), match: false })
    out.push({ text: text.slice(found, found + needle.length), match: true })
    pos = found + needle.length
  }
  if (pos < text.length) out.push({ text: text.slice(pos), match: false })
  return out.length > 0 ? out : [{ text, match: false }]
}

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
  <section class="card tl-detail">
    <div class="card-head">
      <h2>时间窗证据</h2>
      <span class="hint code-text">
        {{ formatDateTime(data.selection.start) }} ~ {{ formatDateTime(data.selection.end) }}
      </span>
    </div>
    <div class="card-body">
      <div class="tl-detail-tabs" role="tablist">
        <button type="button" role="tab" :aria-selected="activeTab === 'device'" :class="{ active: activeTab === 'device' }" @click="activeTab = 'device'">设备快照</button>
        <button type="button" role="tab" :aria-selected="activeTab === 'network'" :class="{ active: activeTab === 'network' }" @click="activeTab = 'network'">连接记录 <span class="tl-count">{{ network.total }}</span></button>
        <button type="button" role="tab" :aria-selected="activeTab === 'screenshots'" :class="{ active: activeTab === 'screenshots' }" @click="activeTab = 'screenshots'">截图 <span class="tl-count">{{ screenshots.length }}</span></button>
        <button type="button" role="tab" :aria-selected="activeTab === 'logcat'" :class="{ active: activeTab === 'logcat' }" @click="activeTab = 'logcat'">logcat <span class="tl-count">{{ logcat.total }}</span></button>
        <button type="button" role="tab" :aria-selected="activeTab === 'events'" :class="{ active: activeTab === 'events' }" @click="activeTab = 'events'">事件 <span class="tl-count">{{ events.length }}</span></button>
      </div>

      <!-- 设备快照 -->
      <div v-if="activeTab === 'device'" class="tl-pane">
        <p v-if="layerNote('device_state')" class="hint">{{ layerNote('device_state') }}</p>
        <template v-if="snapshot">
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

        <div v-if="changes.length > 0" class="tl-changes">
          <div class="tl-section-title">窗口内变化（已去重，最多 50 条）</div>
          <div v-for="(item, index) in changes" :key="`${item.ts ?? index}`" class="tl-change-row">
            <span class="code-text muted">{{ formatDateTime(item.ts) }}</span>
            <span>{{ item.text || item.trigger || '状态变化' }}</span>
          </div>
        </div>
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
          <el-table-column label="收到时间" width="150">
            <template #default="{ row }"><span class="code-text small">{{ formatDateTime(row.ts) }}</span></template>
          </el-table-column>
          <el-table-column label="主机" min-width="160">
            <template #default="{ row }"><span class="code-text">{{ row.host || '—' }}</span></template>
          </el-table-column>
          <el-table-column label="端口" width="70"><template #default="{ row }">{{ row.port ?? '—' }}</template></el-table-column>
          <el-table-column label="协议" width="70"><template #default="{ row }">{{ row.scheme || '—' }}</template></el-table-column>
          <el-table-column label="结果" min-width="110"><template #default="{ row }">{{ row.result || '—' }}</template></el-table-column>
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
              <span class="code-text">{{ formatDateTime(shot.ts) }}</span>
              <span>{{ shot.name || '截图' }}</span>
              <span v-if="shot.step_id" class="muted">{{ shot.step_id }}</span>
              <span v-if="shot.approx" class="muted">（近似时间）</span>
            </figcaption>
          </figure>
        </div>
        <p v-else class="muted">所选时间窗内没有截图。</p>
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
            <span v-if="item.ts" class="code-text muted">{{ formatDateTime(String(item.ts)) }}</span>
            <span class="tl-log-text"><template v-for="(part, pi) in highlightParts(String(item.raw ?? ''), logcat.q || '')" :key="pi"><mark v-if="part.match">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></span>
          </div>
        </div>
        <button v-if="logcat.next_cursor" type="button" class="tl-more" @click="emit('logcat-filter', { q: logcatInput.trim() || undefined, cursor: logcat.next_cursor })">
          {{ moreLabel(logcat) }}
        </button>
      </div>

      <!-- 事件 -->
      <div v-else class="tl-pane">
        <p v-if="layerNote('events')" class="hint">{{ layerNote('events') }}</p>
        <div v-if="events.length > 0" class="tl-events">
          <div v-for="(item, index) in events" :key="index" class="tl-event-row">
            <span class="code-text muted">{{ formatDateTime(String(item.ts ?? '')) }}</span>
            <span class="tl-event-type">{{ item.event_type }}</span>
            <span class="tl-event-text">{{ item.text }}</span>
          </div>
        </div>
        <p v-else class="muted">所选时间窗内没有运行事件。</p>
      </div>
    </div>
  </section>
</template>
