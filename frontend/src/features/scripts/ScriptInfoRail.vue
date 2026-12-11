<script setup lang="ts">
// 编辑器右信息栏：脚本信息（归属 / 启停）/ 最近运行 / 变量。
// ≤1080 时同一个组件放进「信息」抽屉里渲染，不改数据结构。
import { ElMessage, ElMessageBox } from 'element-plus'
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'

import { useProjects } from '@/api/projects'
import { useRuns } from '@/api/runs'
import { useUpdateScript } from '@/api/scripts'
import { formatDateTime, formatRelative, runStatusMeta, sourceMeta } from '@/lib/format'
import type { Project, Script, ScriptData } from '@/types/api'
import InlineNoteField from './InlineNoteField.vue'
import ProjectChip from '@/components/ProjectChip.vue'
import SignalIcon from '@/components/SignalIcon.vue'
import StatusTag from '@/components/StatusTag.vue'

import { displayScriptId, formatRunTimestamp, scriptMetaCounts } from './lib/scriptList'
import { disabledHint, effectiveProjectId, UNASSIGNED_LABEL } from './lib/projects'

const props = defineProps<{
  script: Script
  draft: ScriptData
  /** 已加载的运行列表最多展示几条。 */
  runLimit?: number
}>()

const emit = defineEmits<{
  /** 备注（= 脚本 data.notes）改动：由编辑器页写回草稿。 */
  change: [data: ScriptData]
  'open-settings': []
  'open-runs': []
  'open-run': [runId: number]
  'open-origin': [recordingId: string]
}>()

const router = useRouter()
const runLimit = computed(() => props.runLimit ?? 5)
const recentRunsQuery = useRuns(
  computed(() => ({ script_id: props.script.id, limit: runLimit.value })),
  { refetchInterval: false },
)
const recentRuns = computed(() => recentRunsQuery.data.value?.items ?? [])

const counts = computed(() => scriptMetaCounts({ data: props.draft }))
const variableKeys = computed(() => Object.keys(props.draft.variables ?? {}))
const requiredKeys = computed(() => new Set(props.draft.required_variables ?? []))
const source = computed(() => sourceMeta(props.script.source))

// ---------------------------------------------------------------- 归属 / 启停
const projectsQuery = useProjects()
const projects = computed<Project[]>(() => projectsQuery.data.value ?? [])
const project = computed<Project | null>(() => {
  const id = effectiveProjectId(props.script, new Set(projects.value.map((item) => item.id)))
  return id ? (projects.value.find((item) => item.id === id) ?? null) : null
})
const isEnabled = computed(() => props.script.enabled !== false)
const metadataMutation = useUpdateScript(() => props.script.id)
const reasonDraft = ref('')

async function setEnabled(enabled: boolean): Promise<void> {
  if (enabled === isEnabled.value || metadataMutation.isPending.value) return
  if (!enabled) {
    try {
      const result = await ElMessageBox.prompt(
        '禁用后这个脚本不会出现在控制台的脚本选择器里，也不能运行；被其他脚本引用时，父脚本会在运行前被拦下。可以填写原因（可选）。',
        '禁用脚本',
        {
          confirmButtonText: '禁用',
          cancelButtonText: '取消',
          inputValue: props.script.disabled_reason ?? '',
          inputValidator: (value) => String(value ?? '').length <= 500 || '原因最多 500 字',
        },
      )
      reasonDraft.value = result.value.trim()
    } catch {
      return
    }
  }
  try {
    await metadataMutation.mutateAsync(
      enabled ? { enabled: true } : { enabled: false, disabled_reason: reasonDraft.value },
    )
    ElMessage.success(enabled ? '已启用脚本' : '已禁用脚本')
  } catch {
    // 全局错误提示
  }
}

function openProjectInLibrary(): void {
  const id = project.value?.id
  if (!id) return
  void router.push({ path: '/scripts', query: { project: id } })
}

function isRequired(key: string): boolean {
  return requiredKeys.value.has(key)
}

function openOrigin(): void {
  const recordingId = props.script.origin_recording_id
  if (recordingId) emit('open-origin', recordingId)
}

async function copyScriptId(): Promise<void> {
  try {
    await navigator.clipboard.writeText(props.script.id)
    ElMessage.success('脚本 ID 已复制')
  } catch {
    ElMessage.error('复制失败，请检查浏览器剪贴板权限')
  }
}
</script>

<template>
  <div class="info-rail">
    <section class="rail-card">
      <div class="rail-card-head">
        <h3><SignalIcon name="script" :size="12" />脚本信息</h3>
        <button class="rail-head-action" type="button" @click="emit('open-settings')">
          <SignalIcon name="settings" :size="12" />设置
        </button>
      </div>
      <dl class="rail-kv">
        <!-- 名称 + 脚本 ID：ID 紧跟名称，不再单占一行 -->
        <div>
          <dt>名称</dt>
          <dd class="rail-stack">
            <span class="rail-strong" :title="draft.name || ''">{{ draft.name || '—' }}</span>
            <span class="rail-idline">
              <code class="rail-mono" :title="script.id">{{ displayScriptId(script.id) }}</code>
              <button
                class="icon-btn rail-copy"
                type="button"
                title="复制脚本 ID"
                aria-label="复制脚本 ID"
                @click="copyScriptId"
              >
                <SignalIcon name="copy" :size="11" />
              </button>
            </span>
          </dd>
        </div>
        <!-- 来源 + 来源录制：共用一个「来源」标题，标签在上、录制 ID 在下 -->
        <div>
          <dt>来源</dt>
          <dd class="rail-stack">
            <StatusTag :tone="source.tone">{{ source.label }}</StatusTag>
            <button
              v-if="script.origin_recording_id"
              type="button"
              class="rail-link rail-mono"
              :title="`查看来源录制 ${script.origin_recording_id}`"
              @click="openOrigin"
            >
              {{ script.origin_recording_id }}
            </button>
          </dd>
        </div>
        <div>
          <dt>所属项目</dt>
          <dd>
            <button
              v-if="project"
              type="button"
              class="rail-project"
              title="在脚本库里查看本项目"
              @click="openProjectInLibrary"
            >
              <ProjectChip :name="project.name" />
            </button>
            <span v-else class="rail-muted">{{ UNASSIGNED_LABEL }}</span>
          </dd>
        </div>
        <div>
          <dt>启用</dt>
          <dd class="rail-enabled">
            <el-switch
              :model-value="isEnabled"
              size="small"
              :loading="metadataMutation.isPending.value"
              aria-label="启用脚本"
              @change="setEnabled(Boolean($event))"
            />
            <span v-if="!isEnabled" class="rail-disabled-hint" :title="disabledHint(script)">
              已禁用{{ script.disabled_reason ? `：${script.disabled_reason}` : '' }}
            </span>
            <span v-else class="rail-muted">可在控制台运行</span>
          </dd>
        </div>
        <div class="rail-note-row">
          <dt>备注</dt>
          <dd class="rail-note">
            <InlineNoteField
              :model-value="draft.notes"
              placeholder="暂无～"
              aria-label="脚本备注"
              @update:model-value="emit('change', { ...draft, notes: $event })"
            />
          </dd>
        </div>
        <div>
          <dt>节点 / 变量</dt>
          <dd class="rail-mono">{{ counts.steps }} / {{ counts.variables }}</dd>
        </div>
      </dl>
      <!-- Schema / 更新时间：从两行合并成一条卡片底注 -->
      <div class="rail-foot">
        <span class="rail-mono">v{{ script.schema_version }}</span>
        <span class="rail-foot-sep" aria-hidden="true">·</span>
        <span :title="formatDateTime(script.updated_at)">
          更新 {{ formatRelative(script.updated_at) }}
        </span>
      </div>
    </section>

    <section class="rail-card">
      <div class="rail-card-head">
        <h3><SignalIcon name="clock" :size="12" />最近运行</h3>
        <span class="tag mono rail-count">{{ recentRuns.length }} 条</span>
        <button class="rail-head-action" type="button" @click="emit('open-runs')">全部</button>
      </div>
      <div v-if="recentRunsQuery.isLoading.value" class="hint rail-empty">加载中…</div>
      <div v-else-if="recentRunsQuery.isError.value" class="hint rail-empty">运行记录加载失败</div>
      <div v-else-if="recentRuns.length === 0" class="hint rail-empty">
        尚未运行；在控制台队列里发起。
      </div>
      <ul v-else class="rail-runs">
        <li v-for="run in recentRuns" :key="run.id">
          <button type="button" class="rail-run" :title="`查看运行 #${run.id}`" @click="emit('open-run', run.id)">
            <span class="rail-mono rail-run-id">#{{ run.id }}</span>
            <span class="rail-run-time num">{{ formatRunTimestamp(run.started_at ?? run.created_at) }}</span>
            <StatusTag :tone="runStatusMeta(run.status).tone">
              {{ runStatusMeta(run.status).label }}
            </StatusTag>
          </button>
        </li>
      </ul>
    </section>

    <section class="rail-card">
      <div class="rail-card-head">
        <h3><SignalIcon name="layers" :size="12" />变量</h3>
        <span class="tag mono rail-count">{{ variableKeys.length }}</span>
        <button class="rail-head-action" type="button" @click="emit('open-settings')">管理</button>
      </div>
      <div v-if="variableKeys.length === 0" class="hint rail-empty">暂无变量</div>
      <ul v-else class="rail-vars">
        <li v-for="key in variableKeys" :key="key">
          <code class="rail-mono rail-var-key" :title="key">{{ key }}</code>
          <span class="rail-var-value" :title="draft.variables[key] || ''">
            {{ draft.variables[key] || '（空）' }}
          </span>
          <StatusTag v-if="isRequired(key)" class="rail-var-required" tone="amber">必填</StatusTag>
        </li>
      </ul>
      <div class="hint rail-vars-hint">
        节点用 <code v-pre>{{变量}}</code> 引用；外部传入会覆盖默认值。
      </div>
    </section>
  </div>
</template>

<style scoped>
.info-rail {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  min-height: 0;
  overflow: auto;
}

.rail-card {
  flex: none;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--panel-2);
}

.rail-card-head {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  padding: 0 11px;
  border-bottom: 1px solid var(--line-soft);
}

.rail-card-head h3 {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  color: var(--ink-2);
  font-size: 11.5px;
  font-weight: 600;
}

.rail-count {
  height: 17px;
  padding: 0 5px;
  font-size: 9.5px;
}

.rail-head-action {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
  height: 22px;
  padding: 0 4px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--muted);
  font-family: inherit;
  font-size: 10.5px;
  cursor: pointer;
}

.rail-head-action:hover {
  background: var(--surface-2);
  color: var(--ink);
}

.rail-kv {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 7px 8px;
}

.rail-kv > div {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 26px;
  min-width: 0;
  font-size: 11.5px;
}

.rail-kv dt {
  flex: none;
  color: var(--muted);
  font-size: 11.5px;
}

.rail-kv dd {
  min-width: 0;
  margin: 0;
  overflow: hidden;
  color: var(--ink-2);
  text-align: right;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 名称 / 来源两行：dd 内纵向两行，仍右对齐，和普通值行同一基线 */
.rail-stack {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 3px;
  min-width: 0;
}

.rail-strong {
  overflow: hidden;
  color: var(--ink);
  font-weight: 550;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rail-idline {
  display: flex;
  align-items: center;
  gap: 2px;
  max-width: 100%;
}

.rail-idline .rail-mono {
  overflow: hidden;
  color: var(--muted-2);
  font-size: 9.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rail-idline .rail-copy {
  flex: none;
  width: 18px;
  height: 18px;
}

.rail-note-row {
  align-items: flex-start;
}

/* 备注行：一行式编辑字段要占满右侧剩余宽度，不参与右侧省略。 */
.rail-note {
  flex: 1;
  overflow: visible;
  text-align: left;
  white-space: normal;
}

/* 卡片底注：Schema · 更新时间 */
.rail-foot {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 11px 8px;
  border-top: 1px solid var(--line-soft);
  color: var(--muted-2);
  font-size: 10.5px;
}

.rail-foot-sep {
  color: var(--line-2);
}

.rail-kv .rail-mono {
  color: var(--ink-2);
  font-size: 10px;
}

.rail-ellipsis {
  max-width: 100%;
}

.rail-mono {
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
  font-size: 10.5px;
}

.rail-id {
  display: flex;
  align-items: center;
  gap: 4px;
  justify-content: flex-end;
}

.rail-id .rail-mono {
  overflow: hidden;
  color: var(--muted-2);
  text-overflow: ellipsis;
}

.rail-copy {
  width: 20px;
  height: 20px;
  flex: none;
}

.rail-link {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--accent);
  font-size: 11px;
  cursor: pointer;
}

.rail-link:hover {
  text-decoration: underline;
  text-underline-offset: 2px;
}

.rail-project {
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
}

.rail-project:hover .tag {
  text-decoration: underline;
  text-underline-offset: 2px;
}

.rail-muted {
  color: var(--muted-2);
  font-size: 11px;
}

.rail-enabled {
  display: flex;
  align-items: center;
  gap: 8px;
  justify-content: flex-end;
  min-width: 0;
}

.rail-disabled-hint {
  overflow: hidden;
  color: var(--muted-2);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rail-runs {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 4px;
  list-style: none;
}

.rail-run {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 4px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.rail-run:hover {
  background: var(--surface-hover);
}

.rail-run-id {
  flex: none;
  color: var(--muted);
}

.rail-run-time {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 9.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rail-empty {
  padding: 8px;
  margin: 0;
}

.rail-vars {
  display: flex;
  flex-direction: column;
  gap: 3px;
  margin: 0;
  padding: 5px 8px;
  list-style: none;
}

.rail-vars > li {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
  font-size: 11px;
}

.rail-var-key {
  flex: none;
  max-width: 46%;
  overflow: hidden;
  color: var(--ink-2);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rail-var-value {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--muted);
  font-family: var(--mono);
  font-size: 10.5px;
  text-align: right;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rail-var-required {
  flex: none;
  font-size: 9.5px;
}

.rail-vars-hint {
  padding: 0 8px 8px;
  margin: 0;
}
</style>