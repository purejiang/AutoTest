<script setup lang="ts">
// 事件流（详情页右栏 / 会话页右栏共用）：按时间排序、当前事件高亮、点击定位、
// 坐标系与归因信息；勾选用于批量生成脚本 / 删除。
import { computed, nextTick, ref, watch } from 'vue'

import type { RecordingEvent } from '@/types/api'
import { confidenceMeta, formatTime } from '@/lib/format'
import StatusTag from '@/components/StatusTag.vue'

import {
  eventCoordText,
  eventDurationText,
  eventLocationText,
  eventScreenshotError,
  eventScreenshotUrl,
  eventTargetText,
  recordingKindMeta,
} from './lib/eventDisplay'
import { eventOffsetMs, formatOffsetClock } from './lib/timelineLink'

const props = withDefaults(
  defineProps<{
    events: RecordingEvent[]
    eventCount: number
    selectedSeq?: number | null
    /** 播放头经过的最新事件（播放时高亮"当前事件"）。 */
    activeSeq?: number | null
    selectedSeqs?: number[]
    /** 录制开始时间：有值时列表显示相对偏移（00:01.2）。 */
    startedAt?: string | null
    /** 是否显示勾选（批量生成/删除）；会话事件流不需要。 */
    selectable?: boolean
  }>(),
  { selectedSeq: null, activeSeq: null, selectedSeqs: () => [], startedAt: null, selectable: true },
)

const emit = defineEmits<{
  'update:selectedSeqs': [value: number[]]
  select: [seq: number]
  generate: []
  'delete-selected': []
}>()

const scrollRef = ref<HTMLElement | null>(null)
const selectedSet = computed(() => new Set(props.selectedSeqs))
const allSelected = computed(
  () => props.events.length > 0 && props.events.every((event) => selectedSet.value.has(event.seq)),
)
const someSelected = computed(() => props.selectedSeqs.length > 0 && !allSelected.value)
const selectedEvent = computed(
  () => props.events.find((event) => event.seq === props.selectedSeq) ?? null,
)

function toggleSelect(seq: number, checked: boolean | string | number): void {
  const next = new Set(props.selectedSeqs)
  if (checked) next.add(seq)
  else next.delete(seq)
  emit(
    'update:selectedSeqs',
    [...next].sort((a, b) => a - b),
  )
}

function toggleAll(checked: boolean | string | number): void {
  emit('update:selectedSeqs', checked ? props.events.map((event) => event.seq) : [])
}

function clearSelection(): void {
  emit('update:selectedSeqs', [])
}

function onRowKey(event: KeyboardEvent, seq: number): void {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    emit('select', seq)
  }
}

function eventTimeText(event: RecordingEvent): string {
  if (props.startedAt) {
    const offset = eventOffsetMs(event.created_at, props.startedAt)
    if (offset !== null) return formatOffsetClock(offset)
  }
  return formatTime(event.created_at)
}

watch(
  () => props.selectedSeq,
  async (seq) => {
    if (seq === null || seq === undefined) return
    await nextTick()
    const container = scrollRef.value
    if (!container) return
    const row = container.querySelector<HTMLElement>(`[data-seq="${seq}"]`)
    if (!row) return
    // 只滚列表自身：scrollIntoView 会把整页一起滚到事件区。
    const containerRect = container.getBoundingClientRect()
    const rowRect = row.getBoundingClientRect()
    if (rowRect.top < containerRect.top) {
      container.scrollTop -= containerRect.top - rowRect.top
    } else if (rowRect.bottom > containerRect.bottom) {
      container.scrollTop += rowRect.bottom - containerRect.bottom
    }
  },
)
</script>

<template>
  <section class="recording-steps card">
    <div class="card-head">
      <h2>
        事件流
        <span class="tag blue">{{ eventCount }}</span>
      </h2>
      <span v-if="selectable && selectedSeqs.length > 0" class="hint">已选 {{ selectedSeqs.length }}</span>
      <span v-else-if="events.length < eventCount" class="hint">
        已加载 {{ events.length }} / {{ eventCount }}
      </span>
      <span class="spacer" />
      <template v-if="selectable">
        <el-button v-if="selectedSeqs.length > 0" size="small" type="primary" plain @click="emit('generate')">
          生成脚本
        </el-button>
        <el-button
          v-if="selectedSeqs.length > 0"
          size="small"
          type="danger"
          plain
          @click="emit('delete-selected')"
        >
          删除选中
        </el-button>
        <el-button v-if="selectedSeqs.length > 0" size="small" text @click="clearSelection">清空</el-button>
      </template>
    </div>

    <div v-if="selectable" class="steps-toolbar">
      <el-checkbox :model-value="allSelected" :indeterminate="someSelected" @change="toggleAll">
        全选
      </el-checkbox>
      <span class="hint">点击事件跳转播放位置 · 当前事件高亮 · 勾选可批量生成/删除</span>
    </div>
    <div v-else class="steps-toolbar">
      <span class="steps-live-dot" aria-hidden="true" />
      <span class="hint">按时间排序，新事件自动追加；点击可查看目标 / 坐标系 / 归因</span>
    </div>

    <div ref="scrollRef" class="steps-scroll">
      <div
        v-for="event in events"
        :key="event.seq"
        class="step-row"
        :class="{
          'is-selected': event.seq === selectedSeq,
          'is-active': event.seq === activeSeq && event.seq !== selectedSeq,
          'is-low': event.confidence === 'low',
        }"
        :data-seq="event.seq"
        role="button"
        tabindex="0"
        @click="emit('select', event.seq)"
        @keydown="onRowKey($event, event.seq)"
      >
        <el-checkbox
          v-if="selectable"
          class="step-check"
          :model-value="selectedSet.has(event.seq)"
          @click.stop
          @change="toggleSelect(event.seq, $event)"
        />
        <span v-else class="step-seq-mark">#{{ event.seq }}</span>

        <div class="step-main">
          <div class="step-line">
            <span class="step-seq" v-if="selectable">#{{ event.seq }}</span>
            <span class="step-time">{{ eventTimeText(event) }}</span>
            <StatusTag :tone="recordingKindMeta(event.kind || '').tone">
              {{ recordingKindMeta(event.kind || '').label }}
            </StatusTag>
            <span class="step-title">
              {{ eventTargetText(event) !== '—' ? eventTargetText(event) : eventCoordText(event) }}
            </span>
          </div>
          <div class="step-line step-meta-line">
            <span class="step-location" :title="eventLocationText(event)">{{ eventLocationText(event) }}</span>
            <span v-if="eventCoordText(event) !== '—'" class="step-coord">{{ eventCoordText(event) }}</span>
            <span v-if="eventDurationText(event)" class="step-duration">{{ eventDurationText(event) }}</span>
            <StatusTag :tone="confidenceMeta(event.confidence).tone">
              置信 {{ confidenceMeta(event.confidence).label }}
            </StatusTag>
          </div>
          <div
            v-if="selectedEvent?.seq === event.seq && String(event.payload.confidence_reason ?? '')"
            class="step-reason"
          >
            归因：{{ event.payload.confidence_reason }}
          </div>
        </div>

        <img
          v-if="eventScreenshotUrl(event)"
          class="step-thumb"
          :src="eventScreenshotUrl(event)!"
          alt=""
          loading="lazy"
        />
        <span
          v-else
          class="step-thumb step-thumb-empty"
          :title="eventScreenshotError(event) || '暂无截图'"
        />
      </div>
      <div v-if="events.length === 0" class="steps-empty">暂无事件；在设备上操作后会自动记录。</div>
    </div>
  </section>
</template>

<style scoped>
.recording-steps {
  display: flex;
  min-height: 0;
  flex-direction: column;
}

.recording-steps .card-head h2 {
  display: flex;
  align-items: center;
  gap: 4px;
}

.steps-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  padding: 4px 10px;
  border-bottom: 1px solid var(--line-soft);
  background: var(--panel-2);
}

.steps-toolbar .hint {
  color: var(--muted-2);
  font-size: 10.5px;
}

.steps-live-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--fail);
  box-shadow: 0 0 0 3px var(--fail-soft);
}

.steps-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.step-row {
  display: grid;
  grid-template-columns: 20px minmax(0, 1fr) 32px;
  align-items: center;
  gap: 7px;
  padding: 5px 10px;
  border-bottom: 1px solid var(--line-soft);
  border-left: 3px solid transparent;
  cursor: pointer;
  outline: none;
}

.step-row:hover {
  background: var(--panel-2);
}

.step-row.is-selected {
  border-left-color: var(--accent);
  background: var(--accent-soft);
}

.step-row.is-active {
  border-left-color: var(--accent-line);
  background: var(--panel-2);
}

.step-row.is-low {
  background: var(--warn-soft);
}

.step-row.is-low.is-selected {
  background: var(--accent-soft);
}

.step-row:focus-visible {
  box-shadow: inset 0 0 0 1px var(--accent);
}

.step-check {
  margin-right: 0;
}

.step-seq-mark {
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 10px;
}

.step-main {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}

.step-line {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.step-meta-line {
  min-height: 14px;
  flex-wrap: wrap;
}

.step-seq {
  flex: none;
  color: var(--muted);
  font-family: var(--mono);
  font-size: 10.5px;
}

.step-location {
  overflow: hidden;
  color: var(--muted);
  font-family: var(--mono);
  font-size: 10.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.step-title {
  overflow: hidden;
  color: var(--ink);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.step-coord {
  flex: none;
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 10px;
  white-space: nowrap;
}

.step-time {
  flex: none;
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 10px;
  white-space: nowrap;
}

.step-duration {
  flex: none;
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 10px;
  white-space: nowrap;
}

.step-reason {
  margin-top: 2px;
  padding: 3px 6px;
  border-radius: 4px;
  background: var(--panel-3);
  color: var(--muted);
  font-size: 10px;
  line-height: 1.5;
}

.step-thumb {
  width: 30px;
  height: 44px;
  border: 1px solid var(--line);
  border-radius: 4px;
  background: var(--stage);
  object-fit: cover;
}

.step-thumb-empty {
  display: block;
  background: repeating-linear-gradient(
    45deg,
    var(--panel-3) 0,
    var(--panel-3) 4px,
    var(--panel-2) 4px,
    var(--panel-2) 8px
  );
}

.steps-empty {
  padding: 24px;
  color: var(--muted);
  font-size: 12px;
  text-align: center;
}
</style>