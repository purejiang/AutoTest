<script setup lang="ts">
// 选中事件详情：截图、目标/坐标/时间/时长、归因，以及上一个/下一个/定位/删除。
import { computed } from 'vue'

import type { RecordingEvent } from '@/types/api'
import { confidenceMeta, formatDateTime, formatTime } from '@/lib/format'
import SignalIcon from '@/components/SignalIcon.vue'
import StatusTag from '@/components/StatusTag.vue'

import {
  eventCoordText,
  eventDurationText,
  eventScreenshotError,
  eventScreenshotUrl,
  eventTargetText,
  recordingKindMeta,
} from './lib/eventDisplay'
import { eventOffsetMs, formatOffsetClock } from './lib/timelineLink'

const props = withDefaults(
  defineProps<{
    event: RecordingEvent | null
    index: number
    total: number
    isLive?: boolean
    startedAt?: string | null
  }>(),
  { isLive: false, startedAt: null },
)

const emit = defineEmits<{
  previous: []
  next: []
  seek: [seq: number]
  delete: [seq: number]
}>()

const kindMeta = computed(() => (props.event ? recordingKindMeta(props.event.kind || '') : null))
const screenshot = computed(() => (props.event ? eventScreenshotUrl(props.event) : null))
const offsetText = computed(() => {
  if (!props.event || !props.startedAt) return ''
  const offset = eventOffsetMs(props.event.created_at, props.startedAt)
  return offset === null ? '' : formatOffsetClock(offset)
})
</script>

<template>
  <section class="card event-detail">
    <div class="card-head">
      <h2>事件详情</h2>
      <span v-if="event" class="hint">
        #{{ event.seq }} · {{ formatDateTime(event.created_at) }}
        <template v-if="offsetText"> · 录制偏移 {{ offsetText }}</template>
      </span>
    </div>

    <template v-if="event">
      <div class="node-shot">
        <el-image
          v-if="screenshot"
          :src="screenshot"
          :preview-src-list="[screenshot]"
          fit="contain"
          class="node-shot-image"
          preview-teleported
        />
        <div v-else class="node-shot-empty">
          <strong>{{ eventScreenshotError(event) ? '截图失败' : isLive ? '截图生成中' : '暂无截图' }}</strong>
          <span>{{
            eventScreenshotError(event) ||
            (isLive
              ? '事件已记录，截图会在后台生成；停止录制后仍可查看。'
              : '这条录制没有该节点的截图（旧录制或截图未开启）。')
          }}</span>
        </div>
      </div>

      <div class="node-detail-grid">
        <div class="kv">
          <span>类型</span>
          <strong>
            <StatusTag v-if="kindMeta" :tone="kindMeta.tone">{{ kindMeta.label }}</StatusTag>
          </strong>
        </div>
        <div class="kv">
          <span>置信度</span>
          <strong>
            <StatusTag :tone="confidenceMeta(event.confidence).tone">
              {{ confidenceMeta(event.confidence).label }}
            </StatusTag>
          </strong>
        </div>
        <div class="kv">
          <span>目标</span>
          <strong class="code-text">{{ eventTargetText(event) }}</strong>
        </div>
        <div class="kv">
          <span>坐标</span>
          <strong class="code-text">{{ eventCoordText(event) }}</strong>
        </div>
        <div class="kv">
          <span>时间</span>
          <strong>{{ formatTime(event.created_at) }}</strong>
        </div>
        <div class="kv">
          <span>时长</span>
          <strong>{{ eventDurationText(event) || '—' }}</strong>
        </div>
      </div>

      <div v-if="String(event.payload.confidence_reason ?? '')" class="node-reason">
        归因：{{ event.payload.confidence_reason }}
      </div>

      <div class="node-detail-actions">
        <el-button size="small" :disabled="index <= 0" @click="emit('previous')">上一个</el-button>
        <el-button size="small" :disabled="index < 0 || index >= total - 1" @click="emit('next')">
          下一个
        </el-button>
        <el-button size="small" @click="emit('seek', event.seq)">在视频中定位</el-button>
        <span class="spacer" />
        <el-button size="small" type="danger" @click="emit('delete', event.seq)">
          <SignalIcon name="trash" :size="13" />
          删除事件
        </el-button>
      </div>
    </template>

    <div v-else class="node-empty">点击右侧事件流查看截图、坐标系与归因。</div>
  </section>
</template>

<style scoped>
.event-detail {
  min-width: 0;
}

.node-shot {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 180px;
  max-height: 300px;
  margin-bottom: 8px;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: var(--r-md);
  background: var(--stage);
}

.node-shot-image {
  width: 100%;
  max-height: 300px;
}

.node-shot-image :deep(img) {
  max-height: 300px;
  object-fit: contain;
}

.node-shot-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  padding: 28px 16px;
  color: var(--muted-2);
  text-align: center;
}

.node-shot-empty strong {
  color: var(--muted);
  font-size: 11px;
}

.node-shot-empty span {
  max-width: 30ch;
  font-size: 10px;
  line-height: 1.5;
}

.node-detail-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 7px 10px;
}

.node-detail-grid .kv {
  min-width: 0;
}

.node-detail-grid .kv strong {
  overflow-wrap: anywhere;
  font-size: 10.5px;
}

.node-reason {
  margin-top: 7px;
  padding: 6px 8px;
  border-radius: var(--r-sm);
  background: var(--panel-2);
  color: var(--muted);
  font-size: 10px;
  line-height: 1.5;
}

.node-detail-actions {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  margin-top: 9px;
}

.node-detail-actions .spacer {
  flex: 1;
}

.node-empty {
  padding: 18px;
  color: var(--muted-2);
  font-size: 11px;
  text-align: center;
}
</style>