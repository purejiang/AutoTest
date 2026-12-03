<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import type { ConvertRecordingPayload } from '@/api/recordings'
import type { RecordingEvent } from '@/types/api'
import Notice from '@/components/Notice.vue'

import {
  defaultRange,
  defaultScriptName,
  scopeCount,
  scopeIsValid,
  scopeRequest,
  scopeSummary,
  type ConvertScope,
  type ConvertScopeContext,
  type ConvertScopeKind,
} from './lib/convertScope'

const props = withDefaults(
  defineProps<{
    open: boolean
    recordingName: string
    /** 后端权威事件数；可能大于已加载的 events。 */
    eventCount: number
    /** 已加载节点（节点列表的数据）。 */
    events: RecordingEvent[]
    /** 节点列表里勾选的节点。 */
    selectedEvents: RecordingEvent[]
    /** 同一录制已经生成过脚本。 */
    hasExistingScript?: boolean
    pending?: boolean
    /** 打开时默认选中哪种范围（节点列表批量条用 selected）。 */
    initialScope?: ConvertScopeKind
  }>(),
  { hasExistingScript: false, pending: false, initialScope: 'all' },
)

const emit = defineEmits<{
  'update:open': [value: boolean]
  submit: [payload: ConvertRecordingPayload]
}>()

const scopeKind = ref<ConvertScopeKind>('all')
const seqFrom = ref(1)
const seqTo = ref(1)
const targetMode = ref<'point' | 'element'>('point')
const name = ref('')
const nameEdited = ref(false)

const scope = computed<ConvertScope>(() => ({
  kind: scopeKind.value,
  seqFrom: seqFrom.value,
  seqTo: seqTo.value,
}))
const context = computed<ConvertScopeContext>(() => ({
  events: props.events,
  selectedEvents: props.selectedEvents,
  total: props.eventCount,
}))
const count = computed(() => scopeCount(scope.value, context.value))
const valid = computed(() => scopeIsValid(scope.value, count.value))
const summary = computed(() => scopeSummary(scope.value, count.value))
const truncated = computed(() => props.events.length < props.eventCount)
const maxSeq = computed(() => Math.max(1, defaultRange(props.events).to))

function applyDefaultName(): void {
  name.value = defaultScriptName(props.recordingName, scope.value, count.value)
}

watch(
  () => props.open,
  (open) => {
    if (!open) return
    const range = defaultRange(props.events)
    nameEdited.value = false
    seqFrom.value = range.from
    seqTo.value = range.to
    targetMode.value = 'point'
    scopeKind.value =
      props.initialScope === 'selected' && props.selectedEvents.length > 0 ? 'selected' : 'all'
    applyDefaultName()
  },
  { immediate: true },
)

watch([scopeKind, seqFrom, seqTo], () => {
  if (!nameEdited.value) applyDefaultName()
})

function markNameEdited(): void {
  nameEdited.value = true
}

function close(): void {
  emit('update:open', false)
}

function submit(): void {
  if (!valid.value || props.pending) return
  emit('submit', {
    name: name.value.trim() || undefined,
    target_mode: targetMode.value,
    ...scopeRequest(scope.value, props.selectedEvents),
  })
}
</script>

<template>
  <el-dialog
    :model-value="open"
    :title="hasExistingScript ? '再生成一个脚本' : '转脚本'"
    width="560px"
    append-to-body
    @update:model-value="emit('update:open', $event)"
  >
    <el-form label-position="top" size="small">
      <el-form-item label="脚本名称">
        <el-input
          v-model="name"
          maxlength="200"
          placeholder="默认：录制名称 + 节点范围"
          @input="markNameEdited"
        />
      </el-form-item>

      <el-form-item label="包含节点">
        <el-radio-group v-model="scopeKind">
          <el-radio-button value="all">全部（{{ eventCount }}）</el-radio-button>
          <el-radio-button value="selected" :disabled="selectedEvents.length === 0">
            选中（{{ selectedEvents.length }}）
          </el-radio-button>
          <el-radio-button value="range" :disabled="events.length === 0">区间</el-radio-button>
        </el-radio-group>

        <div v-if="scopeKind === 'range'" class="convert-range">
          <span>从 seq</span>
          <el-input-number v-model="seqFrom" :min="1" :max="maxSeq" size="small" controls-position="right" />
          <span>到</span>
          <el-input-number v-model="seqTo" :min="1" :max="maxSeq" size="small" controls-position="right" />
        </div>

        <div v-if="scopeKind === 'selected' && selectedEvents.length === 0" class="hint">
          先在节点列表勾选要生成脚本的节点。
        </div>
        <div v-else class="hint">{{ summary }}</div>
        <div v-if="scopeKind === 'range' && seqFrom > seqTo" class="convert-error">
          起始 seq 不能大于结束 seq。
        </div>
        <div v-if="truncated" class="hint">
          当前仅加载 {{ events.length }} / 共 {{ eventCount }} 个节点；区间与勾选只覆盖已加载节点。
        </div>
      </el-form-item>

      <el-form-item label="点击定位方式">
        <el-radio-group v-model="targetMode">
          <el-radio-button value="point">绝对坐标（推荐）</el-radio-button>
          <el-radio-button value="element">元素定位</el-radio-button>
        </el-radio-group>
        <div class="hint" style="margin-top: 4px">
          坐标：只记绝对像素点，游戏/自绘界面等无障碍树不可靠时最稳；元素：优先用文本/资源 id 定位。
        </div>
      </el-form-item>

      <Notice severity="info" title="同一录制可多次生成">
        每次生成都会新建脚本；本录制「最新脚本」指向最近一次生成，旧脚本保留在脚本库和本页「已生成脚本」中。
      </Notice>
      <div class="hint convert-tip">
        拆分生成时，建议把开头的 App 启动事件也包含进去，否则回放会从当前界面开始。
      </div>
    </el-form>

    <template #footer>
      <el-button @click="close">取消</el-button>
      <el-button type="primary" :disabled="!valid" :loading="pending" @click="submit">
        {{ hasExistingScript ? '再生成' : '生成脚本' }}
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.convert-range {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 6px;
  color: var(--muted);
  font-size: 11px;
}

.convert-range .el-input-number {
  width: 96px;
}

.convert-error {
  margin-top: 3px;
  color: var(--red);
  font-size: 10.5px;
}

.convert-tip {
  margin-top: 8px;
}
</style>
