<script setup lang="ts">
// 可滚动的录制步骤列表：行点击选中并定位视频，复选框用于批量生成脚本/删除。
import { computed, nextTick, ref, watch } from 'vue'

import type { RecordingEvent } from '@/types/api'
import { formatTime } from '@/lib/format'
import StatusTag from '@/components/StatusTag.vue'

import {
  eventDurationText,
  eventLocationText,
  eventScreenshotError,
  eventScreenshotUrl,
  recordingKindMeta,
} from './lib/eventDisplay'

const props = withDefaults(
  defineProps<{
    events: RecordingEvent[]
    eventCount: number
    selectedSeq?: number | null
    selectedSeqs?: number[]
  }>(),
  { selectedSeq: null, selectedSeqs: () => [] },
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

watch(
  () => props.selectedSeq,
  async (seq) => {
    if (seq === null || seq === undefined) return
    await nextTick()
    const container = scrollRef.value
    if (!container) return
    const row = container.querySelector<HTMLElement>(`[data-seq="${seq}"]`)
    if (!row) return
    // 只滚列表自身：scrollIntoView 会把整页一起滚到步骤区。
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
        步骤
        <span class="tag blue">{{ eventCount }}</span>
      </h2>
      <span v-if="selectedSeqs.length > 0" class="hint">已选 {{ selectedSeqs.length }}</span>
      <span v-else-if="events.length < eventCount" class="hint">
        已加载 {{ events.length }} / {{ eventCount }}
      </span>
      <span class="spacer" />
      <el-button
        v-if="selectedSeqs.length > 0"
        size="small"
        type="primary"
        plain
        @click="emit('generate')"
      >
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
      <el-button v-if="selectedSeqs.length > 0" size="small" text @click="clearSelection">
        清空
      </el-button>
    </div>

    <div class="steps-toolbar">
      <el-checkbox :model-value="allSelected" :indeterminate="someSelected" @change="toggleAll">
        全选
      </el-checkbox>
      <span class="hint">点击步骤查看详情并定位视频 · 勾选可批量生成脚本/删除</span>
    </div>

    <div ref="scrollRef" class="steps-scroll">
      <div
        v-for="event in events"
        :key="event.seq"
        class="step-row"
        :class="{ 'is-selected': event.seq === selectedSeq, 'is-low': event.confidence === 'low' }"
        :data-seq="event.seq"
        role="button"
        tabindex="0"
        @click="emit('select', event.seq)"
        @keydown="onRowKey($event, event.seq)"
      >
        <el-checkbox
          class="step-check"
          :model-value="selectedSet.has(event.seq)"
          @click.stop
          @change="toggleSelect(event.seq, $event)"
        />
        <div class="step-main">
          <div class="step-line">
            <span class="step-seq">#{{ event.seq }}</span>
            <StatusTag :tone="recordingKindMeta(event.kind).tone">
              {{ recordingKindMeta(event.kind).label }}
            </StatusTag>
            <span class="step-time">{{ formatTime(event.created_at) }}</span>
            <span class="step-duration">{{ eventDurationText(event) ?? '' }}</span>
          </div>
          <div class="step-line step-location-line">
            <span class="step-location" :title="eventLocationText(event)">
              {{ eventLocationText(event) }}
            </span>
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
      <div v-if="events.length === 0" class="steps-empty">暂无步骤</div>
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
  border-bottom: 1px solid var(--line-faint);
  background: var(--surface-alt);
}

.steps-toolbar .hint {
  color: var(--muted-2);
  font-size: 10.5px;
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
  border-bottom: 1px solid var(--line-faint);
  border-left: 3px solid transparent;
  cursor: pointer;
  outline: none;
}

.step-row:hover {
  background: var(--surface-hover);
}

.step-row.is-selected {
  border-left-color: var(--accent);
  background: var(--accent-soft);
}

.step-row.is-low {
  background: var(--amber-soft);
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

.step-location-line {
  min-height: 14px;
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

.step-thumb {
  width: 30px;
  height: 44px;
  border: 1px solid var(--line);
  border-radius: 4px;
  background: #0a0c10;
  object-fit: cover;
}

.step-thumb-empty {
  display: block;
  background: repeating-linear-gradient(
    45deg,
    var(--surface-3) 0,
    var(--surface-3) 4px,
    var(--surface-2) 4px,
    var(--surface-2) 8px
  );
}

.steps-empty {
  padding: 24px;
  color: var(--muted);
  font-size: 12px;
  text-align: center;
}
</style>
