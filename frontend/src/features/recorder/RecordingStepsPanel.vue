<script setup lang="ts">
// 事件列表（mockup `.rec-steps`）：时间 / 类型 tag / 描述 / 目标，当前行高亮、点击跳转播放位置。
// 多选模式（selectable）用于勾选事件拆分生成脚本 / 批量删除；默认不显示复选框。
import { computed, nextTick, ref, watch } from 'vue'

import type { RecordingEvent } from '@/types/api'
import StatusTag from '@/components/StatusTag.vue'

import { buildRecordingEventRows } from './lib/eventDisplay'

const props = withDefaults(
  defineProps<{
    events: RecordingEvent[]
    eventCount?: number
    /** 高亮行（播放中跟随播放头；暂停/未播放时为用户选中事件）。 */
    currentSeq?: number | null
    selectedSeqs?: number[]
    startedAt?: string | null
    /** 多选模式：显示复选框与批量操作条。 */
    selectable?: boolean
  }>(),
  { eventCount: 0, currentSeq: null, selectedSeqs: () => [], startedAt: null, selectable: false },
)

const emit = defineEmits<{
  select: [seq: number]
  'update:selectedSeqs': [value: number[]]
  generate: []
  'delete-selected': []
}>()

const scrollRef = ref<HTMLElement | null>(null)
const rows = computed(() => buildRecordingEventRows(props.events, props.startedAt))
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
  () => props.currentSeq,
  async (seq) => {
    if (seq === null || seq === undefined) return
    await nextTick()
    const container = scrollRef.value
    if (!container) return
    const row = container.querySelector<HTMLElement>(`[data-seq="${seq}"]`)
    if (!row) return
    const containerRect = container.getBoundingClientRect()
    const rowRect = row.getBoundingClientRect()
    if (rowRect.top < containerRect.top) container.scrollTop -= containerRect.top - rowRect.top
    else if (rowRect.bottom > containerRect.bottom) container.scrollTop += rowRect.bottom - containerRect.bottom
  },
)

defineExpose({ scrollToCurrent: () => scrollRef.value?.scrollTo({ top: 0 }) })
</script>

<template>
  <div class="rec-event-list">
    <div ref="scrollRef" class="rec-steps">
      <div
        v-for="row in rows"
        :key="row.seq"
        class="rec-step"
        :class="{
          'is-current': row.seq === currentSeq,
          'is-checked': selectedSet.has(row.seq),
          'is-low': row.lowConfidence,
          'has-check': selectable,
        }"
        :data-seq="row.seq"
        :title="String(row.event.payload?.confidence_reason ?? '')"
        role="button"
        tabindex="0"
        @click="emit('select', row.seq)"
        @keydown="onRowKey($event, row.seq)"
      >
        <el-checkbox
          v-if="selectable"
          class="step-check"
          :model-value="selectedSet.has(row.seq)"
          @click.stop
          @change="toggleSelect(row.seq, $event)"
        />
        <span class="rseq mono" :title="`第 ${row.seq} 步`">{{ row.seq }}</span>
        <span class="rtime">{{ row.timeText }}</span>
        <StatusTag class="rtag" :tone="row.kindTone">{{ row.kindTag }}</StatusTag>
        <span class="rdesc" :title="row.description">{{ row.description }}</span>
        <span class="rmeta mono" :title="row.meta">{{ row.meta }}</span>
      </div>
      <div v-if="rows.length === 0" class="steps-empty">暂无事件；在设备上操作后会自动记录。</div>
    </div>

    <div v-if="selectable" class="batch-bar">
      <el-checkbox :model-value="allSelected" :indeterminate="someSelected" @change="toggleAll">
        全选
      </el-checkbox>
      <strong>已选 {{ selectedSeqs.length }} / {{ eventCount || events.length }}</strong>
      <span class="spacer" />
      <el-button
        size="small"
        type="primary"
        plain
        :disabled="selectedSeqs.length === 0"
        @click="emit('generate')"
      >
        生成脚本
      </el-button>
      <el-button
        size="small"
        type="danger"
        plain
        :disabled="selectedSeqs.length === 0"
        @click="emit('delete-selected')"
      >
        删除选中
      </el-button>
      <el-button size="small" text @click="clearSelection">清空</el-button>
    </div>
  </div>
</template>

<style scoped>
.rec-event-list {
  display: flex;
  min-height: 0;
  flex-direction: column;
}

.rec-steps {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 0 16px;
}

.rec-step {
  display: grid;
  grid-template-columns: 30px 42px 46px minmax(0, 1fr) auto;
  gap: 10px;
  align-items: center;
  padding: 7px 6px;
  border-bottom: 1px solid var(--line-soft);
  border-left: 2px solid transparent;
  font-size: 12px;
  cursor: pointer;
  outline: none;
}

.rec-step.has-check {
  grid-template-columns: 18px 30px 42px 46px minmax(0, 1fr) auto;
}

.rec-step:hover {
  background: var(--panel-2);
}

.rec-step.is-current {
  background: var(--accent-soft);
  box-shadow: inset 2px 0 0 var(--accent);
}

.rec-step.is-checked {
  background: var(--accent-soft);
}

.rec-step.is-low .rtime::after {
  margin-left: 3px;
  color: var(--warn);
  content: '·';
}

.rec-step:focus-visible {
  box-shadow: inset 0 0 0 1px var(--accent);
}

.step-check {
  margin: 0;
}

.rseq {
  color: var(--muted-2);
  font-size: 10px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.rec-step.is-current .rseq {
  color: var(--accent);
}

.rtime {
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 10px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.rtag {
  justify-self: start;
}

.rdesc {
  overflow: hidden;
  color: var(--ink-2);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rmeta {
  overflow: hidden;
  max-width: 220px;
  color: var(--muted-2);
  font-size: 9.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.steps-empty {
  padding: 28px 12px;
  color: var(--muted);
  font-size: 12px;
  text-align: center;
}

.batch-bar {
  display: flex;
  align-items: center;
  gap: 9px;
  flex: none;
  flex-wrap: wrap;
  min-height: 34px;
  padding: 4px 10px;
  border-top: 1px solid var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent-ink);
  font-size: 11.5px;
}

.batch-bar .spacer {
  flex: 1;
}

@media (max-width: 900px) {
  .rec-steps {
    padding: 0 8px;
  }

  .rmeta {
    max-width: 120px;
  }
}
</style>