<script setup lang="ts">
import { computed } from 'vue'

import StatusTag from '@/components/StatusTag.vue'

import { formatTimeMs, timelineEventView } from './lib/format'
import type { DetailTabKey, RunTimeline, TimelineStep } from './types'

const props = defineProps<{
  data: RunTimeline
  selectedStep?: TimelineStep | null
}>()

const emit = defineEmits<{
  (e: 'switch-tab', tab: DetailTabKey): void
}>()

const screenshots = computed(() => props.data.evidence.screenshots)
const networkItems = computed(() => props.data.evidence.network.items)
const networkTotal = computed(() => props.data.evidence.network.total)
const changes = computed(() => props.data.evidence.device_state.changes)
const logcatItems = computed(() => props.data.evidence.logcat.items)
const logcatTotal = computed(() => props.data.evidence.logcat.total)
const eventViews = computed(() =>
  props.data.evidence.events.map((item) => ({
    ts: String(item.ts ?? ''),
    ...timelineEventView(item),
  })),
)

const isEmpty = computed(
  () =>
    screenshots.value.length === 0 &&
    networkTotal.value === 0 &&
    changes.value.length === 0 &&
    logcatTotal.value === 0 &&
    eventViews.value.length === 0,
)
</script>

<template>
  <div class="tl-ov">
    <p v-if="isEmpty" class="tl-ov-empty hint">该时间窗内没有记录到事件、截图、连接、日志或状态变化。</p>

    <section v-if="screenshots.length > 0" class="tl-ov-section">
      <div class="tl-ov-head">
        <h3>截图 <span class="hint">（{{ screenshots.length }} 张）</span></h3>
        <button type="button" class="tl-link-btn" @click="emit('switch-tab', 'screenshots')">查看全部 →</button>
      </div>
      <div class="tl-ov-shots">
        <figure v-for="(shot, index) in screenshots.slice(0, 6)" :key="`${shot.artifact_id ?? index}`" class="tl-shot">
          <a :href="shot.url" target="_blank" rel="noopener">
            <img :src="shot.url" :alt="shot.name || '截图'" loading="lazy" />
          </a>
          <figcaption>
            <span class="code-text">{{ formatTimeMs(shot.ts) }}</span>
            <span v-if="shot.step_id" class="muted">{{ shot.step_id }}<template v-if="selectedStep && shot.step_id !== selectedStep.step_id">（邻接节点）</template></span>
          </figcaption>
        </figure>
      </div>
    </section>

    <section v-if="eventViews.length > 0" class="tl-ov-section">
      <div class="tl-ov-head">
        <h3>运行事件 <span class="hint">（{{ eventViews.length }} 条）</span></h3>
        <button type="button" class="tl-link-btn" @click="emit('switch-tab', 'events')">查看全部 →</button>
      </div>
      <div class="tl-events tl-events-compact">
        <div v-for="(ev, index) in eventViews.slice(0, 10)" :key="index" class="tl-event-row" :title="ev.rawText">
          <span class="code-text muted">{{ formatTimeMs(ev.ts) }}</span>
          <StatusTag :tone="ev.tone">{{ ev.label }}</StatusTag>
          <span class="tl-event-text">{{ ev.summary }}</span>
        </div>
      </div>
    </section>

    <section v-if="networkTotal > 0" class="tl-ov-section">
      <div class="tl-ov-head">
        <h3>连接记录 <span class="hint">（{{ networkTotal }} 条）</span></h3>
        <button type="button" class="tl-link-btn" @click="emit('switch-tab', 'network')">查看全部 →</button>
      </div>
      <div class="tl-ov-net-list">
        <div v-for="(row, index) in networkItems.slice(0, 6)" :key="index" class="tl-ov-net-row">
          <span class="code-text muted">{{ formatTimeMs(String(row.ts ?? '')) }}</span>
          <span class="code-text tl-ov-host">{{ row.host || '—' }}<span class="muted">:{{ row.port ?? '—' }}</span></span>
          <span class="muted">{{ row.scheme || '—' }}</span>
          <span :class="row.result === 'connected' ? '' : 'tl-text-warn'">{{ row.result || '—' }}</span>
          <span class="code-text muted">{{ row.duration_ms == null ? '—' : `${row.duration_ms} ms` }}</span>
        </div>
      </div>
    </section>

    <section v-if="changes.length > 0" class="tl-ov-section">
      <div class="tl-ov-head">
        <h3>设备状态变化 <span class="hint">（{{ changes.length }} 条）</span></h3>
        <button type="button" class="tl-link-btn" @click="emit('switch-tab', 'device')">设备快照 →</button>
      </div>
      <div class="tl-events tl-events-compact">
        <div v-for="(item, index) in changes.slice(0, 8)" :key="index" class="tl-change-row">
          <span class="code-text muted">{{ formatTimeMs(item.ts) }}</span>
          <span>{{ item.text || item.trigger || '状态变化' }}</span>
        </div>
      </div>
    </section>

    <section v-if="logcatTotal > 0" class="tl-ov-section">
      <div class="tl-ov-head">
        <h3>logcat <span class="hint">（共 {{ logcatTotal }} 条，以下显示最近 {{ Math.min(12, logcatItems.length) }} 条）</span></h3>
        <button type="button" class="tl-link-btn" @click="emit('switch-tab', 'logcat')">查看全部 →</button>
      </div>
      <div class="tl-logcat tl-logcat-preview">
        <div v-for="(item, index) in logcatItems.slice(-12)" :key="`${item.line ?? index}`" class="tl-log-line">
          <span v-if="item.ts" class="code-text tl-log-ts">{{ formatTimeMs(String(item.ts)) }}</span>
          <span class="tl-log-text">{{ String(item.raw ?? '') }}</span>
        </div>
      </div>
    </section>
  </div>
</template>
