<script setup lang="ts">
// 录制摘要：完整信息（事件/截图/时间/设备/视频/丢弃）+ 关联脚本列表。
import { computed } from 'vue'

import type { Recording, RecordingEvent, RecordingVideoMeta, Script } from '@/types/api'
import { formatBytes, formatDateTime, formatElapsedClock } from '@/lib/format'
import StatusTag from '@/components/StatusTag.vue'

import { formatVideoStatus, recordingDurationMs } from './lib/recordingVideo'
import { recordingKindCounts } from './lib/recordingState'

const props = defineProps<{
  recording: Recording
  events: RecordingEvent[]
  scripts: Script[]
  /** 设备品牌/型号；为空时只显示 serial。 */
  deviceLabel?: string
  videoMeta?: RecordingVideoMeta | null
}>()

const emit = defineEmits<{ 'open-script': [scriptId: string] }>()

const eventCount = computed(() => Number(props.recording.event_count ?? 0))
const kindCounts = computed(() => recordingKindCounts(props.events))
const loadedCount = computed(() => props.events.length)
const screenshotCount = computed(
  () =>
    props.events.filter((event) => {
      const value = event.payload.screenshot
      return typeof value === 'string' && value.trim().length > 0
    }).length,
)
const screenshotText = computed(() => {
  if (loadedCount.value < eventCount.value) {
    return `${screenshotCount.value} / ${eventCount.value}（已加载 ${loadedCount.value} 条）`
  }
  return `${screenshotCount.value} / ${eventCount.value}`
})

const durationMs = computed(() => recordingDurationMs(props.recording))
const durationText = computed(() => {
  if (durationMs.value === null) return '进行中'
  return formatElapsedClock(durationMs.value)
})

const deviceText = computed(() =>
  props.deviceLabel ? `${props.deviceLabel} · ${props.recording.serial}` : props.recording.serial,
)

const droppedCount = computed(() => {
  const value = (props.recording.meta as Record<string, unknown> | null | undefined)?.dropped_while_paused
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : 0
})

const touchDeviceText = computed(() => {
  if (props.recording.mode !== 'physical') return ''
  const meta = (props.recording.meta ?? {}) as Record<string, unknown>
  const name = typeof meta.touch_device_name === 'string' ? meta.touch_device_name : ''
  const path = typeof meta.touch_device === 'string' ? meta.touch_device : ''
  const screenValue = Array.isArray(meta.screen) ? meta.screen : []
  const screen =
    screenValue.length >= 2 && screenValue[0] != null && screenValue[1] != null
      ? `${String(screenValue[0])}×${String(screenValue[1])}`
      : ''
  const device = name && path ? `${name}（${path}）` : name || path
  return [device, screen].filter(Boolean).join(' · ')
})

const videoStatusTone = computed(() => {
  const status = props.videoMeta?.status
  if (status === 'completed' || status === 'recording') return 'green' as const
  if (status === 'partial' || status === 'paused' || status === 'disk_full' || status === 'capped') {
    return 'amber' as const
  }
  if (status === 'failed') return 'red' as const
  return 'gray' as const
})

const videoResolution = computed(() => {
  const segments = props.videoMeta?.segments ?? []
  for (const segment of segments) {
    const size = segment.video_screen ?? segment.screen
    if (Array.isArray(size) && size.length >= 2 && Number(size[0]) > 0 && Number(size[1]) > 0) {
      return `${Number(size[0])}×${Number(size[1])}`
    }
  }
  return ''
})

const videoDuration = computed(() => {
  const segments = props.videoMeta?.segments ?? []
  if (segments.length === 0) return ''
  const total = segments.reduce((sum, segment) => sum + Math.max(0, segment.duration_ms), 0)
  return total > 0 ? formatElapsedClock(total) : ''
})
</script>

<template>
  <section class="card recording-summary-card">
    <div class="card-head">
      <h2>录制摘要</h2>
      <span class="hint">事件、截图、视频与关联脚本</span>
      <span class="spacer" />
      <div v-if="kindCounts.length > 0" class="summary-kinds" aria-label="事件类型计数">
        <span v-for="item in kindCounts" :key="item.key" class="kind-chip">
          {{ item.label }} <b>{{ item.count }}</b>
        </span>
      </div>
    </div>
    <div class="card-body summary-layout">
      <div class="summary-grid">
        <div class="kv">
          <span>事件数</span>
          <strong>{{ eventCount }}</strong>
        </div>
        <div class="kv">
          <span>有截图</span>
          <strong>{{ screenshotText }}</strong>
        </div>
        <div class="kv">
          <span>总时长</span>
          <strong>{{ durationText }}</strong>
        </div>
        <div class="kv">
          <span>开始时间</span>
          <strong>{{ formatDateTime(recording.started_at) }}</strong>
        </div>
        <div class="kv">
          <span>结束时间</span>
          <strong>{{ formatDateTime(recording.ended_at) }}</strong>
        </div>
        <div class="kv">
          <span>设备</span>
          <strong class="code-text" :title="deviceText">{{ deviceText }}</strong>
        </div>
        <div class="kv kv-wide">
          <span>视频</span>
          <strong class="video-line">
            <StatusTag :tone="videoStatusTone">{{
              videoMeta ? formatVideoStatus(videoMeta.status) : '无视频'
            }}</StatusTag>
            <span v-if="videoMeta?.segments.length" class="hint">
              {{ videoMeta.segments.length }} 段
              <template v-if="videoResolution"> · {{ videoResolution }}</template>
              <template v-if="videoMeta.total_bytes > 0">
                · {{ formatBytes(videoMeta.total_bytes) }}
              </template>
              <template v-if="videoDuration"> · {{ videoDuration }}</template>
            </span>
            <span v-if="videoMeta?.error" class="hint video-error">{{ videoMeta.error }}</span>
          </strong>
        </div>
        <div v-if="droppedCount > 0" class="kv">
          <span>暂停丢弃</span>
          <strong>{{ droppedCount }} 个事件</strong>
        </div>
        <div v-if="touchDeviceText" class="kv kv-wide">
          <span>采集设备</span>
          <strong class="code-text" :title="touchDeviceText">{{ touchDeviceText }}</strong>
        </div>
      </div>

      <div class="summary-scripts">
        <div class="scripts-head">
          <strong>关联脚本（{{ scripts.length }}）</strong>
        </div>
        <div v-if="scripts.length > 0" class="scripts-list">
          <button
            v-for="script in scripts"
            :key="script.id"
            type="button"
            class="script-row"
            :class="{ latest: script.id === recording.script_id }"
            @click="emit('open-script', script.id)"
          >
            <span class="script-name">{{ script.name }}</span>
            <span class="script-meta">
              {{ script.step_count }} 步 · {{ formatDateTime(script.created_at) }}
            </span>
            <span v-if="script.id === recording.script_id" class="script-latest">最新</span>
          </button>
        </div>
        <div v-else class="hint scripts-empty">尚未生成；停止录制后可选择节点转脚本。</div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.summary-kinds {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.kind-chip {
  padding: 1px 6px;
  border: 1px solid var(--line);
  border-radius: 999px;
  color: var(--muted);
  font-size: 10px;
  white-space: nowrap;
}

.kind-chip b {
  color: var(--ink);
  font-family: var(--mono);
  font-size: 10px;
}

.summary-layout {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(260px, 1fr);
  gap: 12px;
}

.summary-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px 16px;
  align-content: start;
}

.summary-grid .kv {
  min-width: 0;
}

.summary-grid .kv > span {
  white-space: nowrap;
}

.summary-grid .kv > strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.summary-grid .kv-wide {
  grid-column: 1 / -1;
}

.video-line {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex-wrap: wrap;
}

.video-error {
  color: var(--amber);
  white-space: normal;
}

.summary-scripts {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 5px;
  padding-left: 12px;
  border-left: 1px solid var(--line-faint);
}

.scripts-head {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--ink);
  font-size: 11.5px;
}

.scripts-list {
  display: flex;
  max-height: 150px;
  flex-direction: column;
  gap: 4px;
  overflow: auto;
}

.script-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 2px 8px;
  padding: 4px 6px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--ink);
  cursor: pointer;
  text-align: left;
}

.script-row:hover {
  border-color: var(--line);
  background: var(--surface-hover);
}

.script-row.latest {
  border-color: var(--accent-line);
  background: var(--accent-soft);
}

.script-name {
  overflow: hidden;
  font-size: 11.5px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.script-meta {
  grid-column: 1;
  overflow: hidden;
  color: var(--muted-2);
  font-size: 10.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.script-latest {
  grid-column: 2;
  grid-row: 1 / span 2;
  align-self: center;
  padding: 0 4px;
  border-radius: 4px;
  background: var(--accent);
  color: #fff;
  font-size: 10px;
  line-height: 16px;
}

.scripts-empty {
  padding: 4px 0;
  color: var(--muted);
  font-size: 11px;
}

@media (max-width: 1000px) {
  .summary-kinds {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.kind-chip {
  padding: 1px 6px;
  border: 1px solid var(--line);
  border-radius: 999px;
  color: var(--muted);
  font-size: 10px;
  white-space: nowrap;
}

.kind-chip b {
  color: var(--ink);
  font-family: var(--mono);
  font-size: 10px;
}

.summary-layout {
    grid-template-columns: minmax(0, 1fr);
  }

  .summary-scripts {
    padding-top: 10px;
    padding-left: 0;
    border-top: 1px solid var(--line-faint);
    border-left: 0;
  }
}
</style>
