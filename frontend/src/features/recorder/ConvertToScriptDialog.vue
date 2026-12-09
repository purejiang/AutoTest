<script setup lang="ts">
// 转脚本弹窗（对齐 dialog-convert）：转换范围 + 脚本名称 + 目标定位方式 +
// 生成节点预览（事件只读 / 自定义节点可编辑）+ 生成后打开编辑器。
// 自定义节点不进入 to_script 请求：生成脚本后由页面对 ScriptData 追加节点再 PUT 写回。
import { computed, ref, watch } from 'vue'

import { useProjects } from '@/api/projects'
import type { ConvertRecordingPayload } from '@/api/recordings'
import type { RecordingEvent } from '@/types/api'
import Notice from '@/components/Notice.vue'
import SignalIcon from '@/components/SignalIcon.vue'
import StatusTag from '@/components/StatusTag.vue'

import {
  projectTone,
  readLastProject,
  UNASSIGNED_LABEL,
  writeLastProject,
} from '@/features/scripts/lib/projects'
import CustomNodesEditor from './CustomNodesEditor.vue'
import { buildRecordingEventRows } from './lib/eventDisplay'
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
    /** 默认定位方式；从设置读取，缺省元素优先。 */
    defaultTargetMode?: 'point' | 'element'
    /** 录制设备分辨率，用于坐标换算提示。 */
    sourceResolution?: string
  }>(),
  {
    hasExistingScript: false,
    pending: false,
    initialScope: 'all',
    customNodes: () => [],
    error: '',
    retryMode: false,
    defaultTargetMode: 'element',
    sourceResolution: '',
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
const targetMode = ref<'point' | 'element'>('element')
const name = ref('')
const nameEdited = ref(false)
const openEditor = ref(true)
/** 生成的脚本归入哪个项目：'' = 未归类；默认沿用上次选择。 */
const projectId = ref('')
const editorRef = ref<{ add: () => void } | null>(null)

const projectsQuery = useProjects()
const projects = computed(() => projectsQuery.data.value ?? [])

function defaultProject(): string {
  const last = readLastProject()
  return last && projects.value.some((project) => project.id === last) ? last : ''
}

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
const customCount = computed(() => props.customNodes.length)
const nodeTotal = computed(() => count.value + customCount.value)

/** 预览按当前范围过滤；区间/勾选只覆盖已加载节点（与 payload 规则一致）。 */
const previewEvents = computed(() => {
  if (scopeKind.value === 'all') return props.events
  if (scopeKind.value === 'selected') {
    const selected = new Set(props.selectedEvents.map((event) => event.seq))
    return props.events.filter((event) => selected.has(event.seq))
  }
  return props.events.filter((event) => event.seq >= seqFrom.value && event.seq <= seqTo.value)
})
const previewRows = computed(() => buildRecordingEventRows(previewEvents.value, null))
const previewVisible = computed(() => previewRows.value.slice(0, 20))
const previewRest = computed(() => Math.max(0, previewRows.value.length - previewVisible.value.length))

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
    targetMode.value = props.defaultTargetMode === 'point' ? 'point' : 'element'
    openEditor.value = true
    scopeKind.value =
      props.initialScope === 'selected' && props.selectedEvents.length > 0 ? 'selected' : 'all'
    projectId.value = defaultProject()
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
  writeLastProject(projectId.value || null)
  emit(
    'submit',
    {
      name: name.value.trim() || undefined,
      target_mode: targetMode.value,
      ...(projectId.value ? { project_id: projectId.value } : {}),
      ...scopeRequest(scope.value, props.selectedEvents),
    },
    { customNodes: props.customNodes.map((draft) => ({ ...draft })), openEditor: openEditor.value },
  )
}

function addCustomNode(): void {
  editorRef.value?.add()
}
</script>

<template>
  <el-dialog
    :model-value="open"
    :title="hasExistingScript ? '再生成一个脚本' : '转为脚本'"
    width="600px"
    append-to-body
    @update:model-value="emit('update:open', $event)"
  >
    <div class="conv-sub">
      {{ eventCount }} 个事件<template v-if="customCount > 0"> + {{ customCount }} 个自定义节点</template>，
      将转换为 {{ nodeTotal }} 个步骤。
    </div>

    <el-form label-position="top" size="small" @submit.prevent="submit">
      <el-form-item label="脚本名称">
        <el-input
          v-model="name"
          maxlength="200"
          placeholder="默认：录制名称 + 节点范围"
          @input="markNameEdited"
        />
      </el-form-item>

      <el-form-item v-if="projects.length > 0" label="归属项目">
        <el-select v-model="projectId" style="width: 100%" aria-label="归属项目">
          <el-option value="" :label="UNASSIGNED_LABEL" />
          <el-option
            v-for="project in projects"
            :key="project.id"
            :value="project.id"
            :label="project.name"
          >
            <span class="conv-project-option">
              <span class="project-dot" :class="projectTone(project)" />
              {{ project.name }}
            </span>
          </el-option>
        </el-select>
      </el-form-item>

      <el-form-item label="转换范围">
        <el-radio-group v-model="scopeKind">
          <el-radio-button value="all">全部（{{ eventCount }}）</el-radio-button>
          <el-radio-button value="selected" :disabled="selectedEvents.length === 0">
            勾选（{{ selectedEvents.length }}）
          </el-radio-button>
          <el-radio-button value="range" :disabled="events.length === 0">区间</el-radio-button>
        </el-radio-group>

        <div v-if="scopeKind === 'range'" class="conv-range">
          <span>从 seq</span>
          <el-input-number v-model="seqFrom" :min="1" :max="maxSeq" size="small" controls-position="right" />
          <span>到</span>
          <el-input-number v-model="seqTo" :min="1" :max="maxSeq" size="small" controls-position="right" />
        </div>
        <div v-if="scopeKind === 'selected' && selectedEvents.length === 0" class="hint">
          先在事件列表勾选要生成脚本的节点。
        </div>
        <div v-else class="hint">{{ summary }}</div>
        <div v-if="scopeKind === 'range' && seqFrom > seqTo" class="conv-error">
          起始 seq 不能大于结束 seq。
        </div>
        <div v-if="truncated" class="hint">
          当前仅加载 {{ events.length }} / 共 {{ eventCount }} 个节点；区间与勾选只覆盖已加载节点。
        </div>
      </el-form-item>

      <div class="conv-switch">
        <label class="conv-switch-label">
          <strong>生成后立即打开编辑器</strong>
          <span>便于先调整定位再运行；关闭后留在本页，可在「关联脚本」打开。</span>
        </label>
        <el-switch v-model="openEditor" />
      </div>

      <div class="conv-nodes-head">
        <span class="conv-nodes-title">生成节点 <b>{{ nodeTotal }}</b> 个</span>
        <span class="spacer" />
        <el-button size="small" text @click="addCustomNode">
          <SignalIcon name="plus" :size="12" />
          自定义节点
        </el-button>
      </div>

      <div class="conv-nodes">
        <div v-for="row in previewVisible" :key="`e${row.seq}`" class="conv-node">
          <StatusTag :tone="row.kindTone">{{ row.kindTag }}</StatusTag>
          <span class="cn-name" :title="row.description">{{ row.description }}</span>
          <span class="cn-target mono" :title="row.meta">{{ row.meta }}</span>
          <span />
        </div>
        <div v-if="previewRest > 0" class="conv-more hint">还有 {{ previewRest }} 个事件节点未展开。</div>
        <div v-if="previewRows.length === 0" class="conv-more hint">当前范围没有可转换的事件节点。</div>

        <CustomNodesEditor
          ref="editorRef"
          :model-value="customNodes"
          :events="events"
          @update:model-value="updateCustomNodes"
        />
      </div>
      <div v-if="!customValid" class="conv-error" role="alert">{{ customErrors[0]?.message }}</div>
      <div class="hint conv-tip">
        录制的节点只读；自定义节点可编辑类型、名称、目标，生成时一并写入脚本。
        同一录制可多次生成，每次新建脚本，旧脚本保留在「关联脚本」中。
      </div>

      <el-form-item label="点击定位方式" class="conv-target-mode">
        <el-radio-group v-model="targetMode">
          <el-radio-button value="element">元素优先（跨设备推荐）</el-radio-button>
          <el-radio-button value="point">坐标（按源分辨率换算）</el-radio-button>
        </el-radio-group>
        <div class="hint conv-tip">
          元素优先用文本/资源 id；坐标模式会按录制设备
          <template v-if="sourceResolution && sourceResolution !== '—'">{{ sourceResolution }} </template>
          的分辨率换算到当前设备。
          <template v-if="!sourceResolution || sourceResolution === '—'">
            该录制没有源分辨率，坐标只能按绝对像素使用。
          </template>
        </div>
      </el-form-item>

      <Notice v-if="error" severity="danger" title="自定义节点写入失败">
        {{ error }}（脚本已生成；可重试写入，或关闭后到脚本库继续编辑。）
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
        <SignalIcon v-if="!retryMode" name="script" :size="12" />
        {{ retryMode ? '重试写入节点' : hasExistingScript ? '再生成脚本' : '转换' }}
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.conv-project-option {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

.conv-sub {
  margin: -2px 0 12px;
  color: var(--muted);
  font-size: 11.5px;
  line-height: 1.5;
}

.conv-range {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 6px;
  color: var(--muted);
  font-size: 11px;
}

.conv-range .el-input-number {
  width: 96px;
}

.conv-error {
  margin-top: 4px;
  color: var(--fail);
  font-size: 10.5px;
}

.conv-switch {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 2px 0 12px;
}

.conv-switch-label {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}

.conv-switch-label strong {
  color: var(--ink-2);
  font-size: 11.5px;
  font-weight: 500;
}

.conv-switch-label span {
  color: var(--muted-2);
  font-size: 10px;
  line-height: 1.45;
}

.conv-nodes-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-bottom: 5px;
  border-bottom: 1px solid var(--line-soft);
}

.conv-nodes-title {
  color: var(--muted);
  font-size: 11px;
}

.conv-nodes-title b {
  color: var(--ink);
  font-family: var(--mono);
  font-size: 11px;
}

.conv-nodes-head .spacer {
  flex: 1;
}

.conv-nodes-head :deep(.signal-ic) {
  margin-right: 3px;
  vertical-align: -2px;
}

.conv-nodes {
  max-height: 260px;
  overflow: auto;
  margin-bottom: 6px;
}

.conv-node {
  display: grid;
  grid-template-columns: 58px minmax(0, 1fr) 150px 18px;
  gap: 8px;
  align-items: center;
  padding: 5px 0;
  border-bottom: 1px solid var(--line-soft);
}

.conv-node :deep(.tag) {
  justify-self: start;
}

.cn-name {
  overflow: hidden;
  color: var(--ink-2);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cn-target {
  overflow: hidden;
  color: var(--muted-2);
  font-size: 9.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.conv-more {
  padding: 5px 0;
  color: var(--muted-2);
  font-size: 10px;
}

.conv-tip {
  margin-top: 4px;
}

.conv-target-mode {
  margin-top: 10px;
}
</style>