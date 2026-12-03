<script setup lang="ts">
// 转脚本弹窗：范围（全部 / 勾选 / 区间）+ 自定义节点 + 生成后打开编辑器。
// 自定义节点不进入 to_script 请求：生成脚本后由页面把节点追加到 ScriptData 并用 PUT 写回。
import { computed, ref, watch } from 'vue'

import type { ConvertRecordingPayload } from '@/api/recordings'
import type { RecordingEvent } from '@/types/api'
import Notice from '@/components/Notice.vue'
import StatusTag from '@/components/StatusTag.vue'

import CustomNodesEditor from './CustomNodesEditor.vue'
import { recordingKindMeta } from './lib/eventDisplay'
import { validateCustomNodes, type CustomNodeDraft } from './lib/customNodes'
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

export interface ConvertSubmitOptions {
  customNodes: CustomNodeDraft[]
  openEditor: boolean
}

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
    /** 会话里标记 / 弹窗里编辑的自定义节点。 */
    customNodes?: CustomNodeDraft[]
    /** 转换后追加节点失败时的错误（脚本已生成但自定义节点没写进去）。 */
    error?: string
    /** 脚本已生成、只差自定义节点写入：主按钮改为「重试写入节点」。 */
    retryMode?: boolean
  }>(),
  {
    hasExistingScript: false,
    pending: false,
    initialScope: 'all',
    customNodes: () => [],
    error: '',
    retryMode: false,
  },
)

const emit = defineEmits<{
  'update:open': [value: boolean]
  'update:customNodes': [value: CustomNodeDraft[]]
  submit: [payload: ConvertRecordingPayload, options: ConvertSubmitOptions]
  retry: []
}>()

const scopeKind = ref<ConvertScopeKind>('all')
const seqFrom = ref(1)
const seqTo = ref(1)
const targetMode = ref<'point' | 'element'>('point')
const name = ref('')
const nameEdited = ref(false)
const openEditor = ref(true)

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
const customErrors = computed(() => validateCustomNodes(props.customNodes))
const customValid = computed(() => customErrors.value.length === 0)

/** 预览按当前范围过滤；区间/勾选只覆盖已加载节点（与 payload 规则一致）。 */
const previewEvents = computed(() => {
  if (scopeKind.value === 'all') return props.events
  if (scopeKind.value === 'selected') {
    const selected = new Set(props.selectedEvents.map((event) => event.seq))
    return props.events.filter((event) => selected.has(event.seq))
  }
  return props.events.filter(
    (event) => event.seq >= seqFrom.value && event.seq <= seqTo.value,
  )
})
const previewVisible = computed(() => previewEvents.value.slice(0, 6))
const previewRest = computed(() => Math.max(0, previewEvents.value.length - previewVisible.value.length))
const customCount = computed(() => props.customNodes.length)
const nodeTotal = computed(() => count.value + customCount.value)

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
    openEditor.value = true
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

function updateCustomNodes(value: CustomNodeDraft[]): void {
  emit('update:customNodes', value)
}

function submit(): void {
  if (props.retryMode) {
    if (!props.pending) emit('retry')
    return
  }
  if (!valid.value || props.pending || !customValid.value) return
  emit(
    'submit',
    {
      name: name.value.trim() || undefined,
      target_mode: targetMode.value,
      ...scopeRequest(scope.value, props.selectedEvents),
    },
    { customNodes: props.customNodes.map((draft) => ({ ...draft })), openEditor: openEditor.value },
  )
}

function eventTitle(event: RecordingEvent): string {
  const payload = (event.payload ?? {}) as RecordingEvent['payload']
  const text = typeof payload.text === 'string' ? payload.text : ''
  if (payload.from || payload.to) {
    const from = payload.from as { x?: number; y?: number } | null
    const to = payload.to as { x?: number; y?: number } | null
    return `${from?.x ?? '?'},${from?.y ?? '?'} → ${to?.x ?? '?'},${to?.y ?? '?'}`
  }
  if (text) return `输入「${text}」`
  const target = payload.node
  if (target) {
    if (target.by === 'point') return `坐标 (${target.x ?? '?'}, ${target.y ?? '?'})`
    return `${target.by} = ${target.value ?? ''}`
  }
  if (payload.x !== undefined || payload.y !== undefined) return `${payload.x ?? '?'}, ${payload.y ?? '?'}`
  return event.kind
}
</script>

<template>
  <el-dialog
    :model-value="open"
    :title="hasExistingScript ? '再生成一个脚本' : '转脚本'"
    width="600px"
    append-to-body
    @update:model-value="emit('update:open', $event)"
  >
    <el-form label-position="top" size="small" @submit.prevent="submit">
      <div class="convert-sub">
        {{ eventCount }} 个事件<template v-if="customCount > 0"> + {{ customCount }} 个自定义节点</template>，
        将转换为 {{ nodeTotal }} 个步骤。
      </div>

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
          先在事件列表勾选要生成脚本的节点。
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

      <div class="convert-preview">
        <div class="convert-preview-head">
          <strong>生成节点预览</strong>
          <span class="hint">{{ nodeTotal }} 个</span>
        </div>
        <div v-if="previewVisible.length > 0" class="convert-preview-list">
          <div v-for="event in previewVisible" :key="event.seq" class="convert-preview-row">
            <span class="preview-seq">#{{ event.seq }}</span>
            <StatusTag :tone="recordingKindMeta(event.kind || '').tone">
              {{ recordingKindMeta(event.kind || '').label.split(' ')[0] }}
            </StatusTag>
            <span class="preview-title" :title="eventTitle(event)">{{ eventTitle(event) }}</span>
          </div>
          <div v-if="previewRest > 0" class="hint">还有 {{ previewRest }} 个节点未展开。</div>
        </div>
        <div v-else class="hint">当前范围没有可转换的节点。</div>
      </div>

      <CustomNodesEditor
        :model-value="customNodes"
        :events="events"
        @update:model-value="updateCustomNodes"
      />
      <div v-if="!customValid" class="convert-error" role="alert">
        {{ customErrors[0]?.message }}
      </div>

      <el-form-item label="生成后立即打开编辑器">
        <el-switch v-model="openEditor" />
        <div class="hint">便于先调整定位再运行；关闭后留在本页，可在「关联脚本」里打开。</div>
      </el-form-item>

      <Notice v-if="error" severity="danger" title="自定义节点写入失败">
        {{ error }}（脚本已生成；可关闭弹窗到脚本库继续编辑，或重试。）
      </Notice>
      <Notice severity="info" title="同一录制可多次生成">
        每次生成都会新建脚本；本录制「最新脚本」指向最近一次生成，旧脚本保留在脚本库和本页「已生成脚本」中。
      </Notice>
    </el-form>

    <template #footer>
      <el-button @click="close">取消</el-button>
      <el-button
        type="primary"
        :disabled="retryMode ? false : !valid || !customValid"
        :loading="pending"
        @click="submit"
      >
        {{ retryMode ? '重试写入节点' : hasExistingScript ? '再生成' : '生成脚本' }}
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.convert-sub {
  margin-bottom: 4px;
  color: var(--muted);
  font-size: 11.5px;
  line-height: 1.5;
}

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
  color: var(--fail);
  font-size: 10.5px;
}

.convert-preview {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 2px 0 10px;
}

.convert-preview-head {
  display: flex;
  align-items: center;
  gap: 6px;
}

.convert-preview-head strong {
  color: var(--ink);
  font-size: 11.5px;
  font-weight: 600;
}

.convert-preview-list {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--line);
  border-radius: 7px;
  overflow: hidden;
}

.convert-preview-row {
  display: grid;
  grid-template-columns: 34px 64px minmax(0, 1fr);
  align-items: center;
  gap: 7px;
  padding: 4px 7px;
  border-bottom: 1px solid var(--line-soft);
  background: var(--panel-2);
}

.convert-preview-row:last-child {
  border-bottom: 0;
}

.preview-seq {
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 10px;
}

.preview-title {
  min-width: 0;
  overflow: hidden;
  color: var(--ink);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.convert-preview-list .hint {
  padding: 4px 7px;
}
</style>