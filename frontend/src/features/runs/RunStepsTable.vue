<script setup lang="ts">
import { computed, ref } from 'vue'

import type { Artifact, StepResult } from '@/types/api'
import { buildResultStepRows, type ResultStepRow } from '@/lib/runSteps'
import {
  artifactHref,
  artifactKindMeta,
  formatDuration,
  prettyJson,
  stepConditionOutcome,
  stepFailureOwnedByChild,
  stepStatusMeta,
  stepWaitMs,
} from '@/lib/format'
import {
  artifactDisplayName,
  groupArtifactsByStep,
  isImageArtifact,
} from '@/lib/artifacts'
import ImageViewer from '@/components/ImageViewer.vue'
import StatusTag from '@/components/StatusTag.vue'
import TreeGuides from '@/components/TreeGuides.vue'

const props = defineProps<{
  steps: StepResult[]
  currentStepId?: string | null
  artifacts?: Artifact[]
}>()

/** 父脚本节点在前、子脚本内部节点紧跟父节点缩进展示；旧运行没有 sub_script 元数据时保持平铺。 */
const rows = computed<ResultStepRow[]>(() => buildResultStepRows(props.steps))

const outcomeMap = computed(
  () => new Map(props.steps.map((step) => [step.id, stepConditionOutcome(step)] as const)),
)

const waitMap = computed(() => new Map(props.steps.map((step) => [step.id, stepWaitMs(step)] as const)))

// 节点证据：失败 logcat / 域名抓包 / 截图都按 step_result_id 关联到节点。
const artifactsByStep = computed(() => groupArtifactsByStep(props.artifacts ?? []))
const hasRunLogcat = computed(() =>
  (props.artifacts ?? []).some(
    (artifact) => artifact.kind === 'logcat' && artifact.step_result_id == null,
  ),
)
const hasRunNetwork = computed(() =>
  (props.artifacts ?? []).some(
    (artifact) => artifact.kind === 'network' && artifact.step_result_id == null,
  ),
)

function evidenceFor(step: StepResult): Artifact[] {
  return artifactsByStep.value.get(step.id) ?? []
}

function hrefOf(artifact: Artifact): string | null {
  return artifactHref(artifact)
}

function nameOf(artifact: Artifact): string {
  return artifactDisplayName(artifact)
}

const evidencePreview = ref<{ urls: string[]; index: number } | null>(null)

function openEvidenceImage(step: StepResult, artifact: Artifact): void {
  const images = evidenceFor(step)
    .filter(isImageArtifact)
    .map((item) => ({ artifact: item, href: hrefOf(item) }))
    .filter((item): item is { artifact: Artifact; href: string } => Boolean(item.href))
  const index = images.findIndex((item) => item.artifact.id === artifact.id)
  if (index >= 0) evidencePreview.value = { urls: images.map((item) => item.href), index }
}

function outcomeFor(step: StepResult) {
  return outcomeMap.value.get(step.id) ?? null
}

function waitFor(step: StepResult): number | null {
  return waitMap.value.get(step.id) ?? null
}

function rowClassName({ row }: { row: ResultStepRow }): string {
  if (row.status === 'failed' || row.status === 'error') return 'step-row-failed'
  if (row.step_id === props.currentStepId) return 'step-row-current'
  return ''
}
</script>

<template>
  <el-table
    :data="rows"
    row-key="id"
    class="steps-table"
    :row-class-name="rowClassName"
    max-height="460"
    scrollbar-always-on
  >
    <el-table-column type="expand" width="36">
      <template #default="{ row }">
        <div style="padding: 4px 12px 10px">
          <template v-if="evidenceFor(row).length">
            <div class="hint" style="margin-bottom: 4px">节点证据</div>
            <div class="step-evidence">
              <template v-for="artifact in evidenceFor(row)" :key="artifact.id">
                <button
                  v-if="isImageArtifact(artifact) && hrefOf(artifact)"
                  type="button"
                  class="step-evidence-item step-evidence-button"
                  :title="`查看大图：${nameOf(artifact)}`"
                  @click="openEvidenceImage(row, artifact)"
                >
                  <StatusTag :tone="artifactKindMeta(artifact.kind).tone">
                    {{ artifactKindMeta(artifact.kind).label }}
                  </StatusTag>
                  <span>{{ nameOf(artifact) }}</span>
                </button>
                <a
                  v-else-if="hrefOf(artifact)"
                  class="step-evidence-item"
                  :href="hrefOf(artifact) ?? undefined"
                  target="_blank"
                  rel="noreferrer"
                >
                  <StatusTag :tone="artifactKindMeta(artifact.kind).tone">
                    {{ artifactKindMeta(artifact.kind).label }}
                  </StatusTag>
                  <span>{{ nameOf(artifact) }}</span>
                </a>
                <span v-else class="step-evidence-item">
                  <StatusTag :tone="artifactKindMeta(artifact.kind).tone">
                    {{ artifactKindMeta(artifact.kind).label }}
                  </StatusTag>
                  <span>{{ nameOf(artifact) }}</span>
                  <span class="muted small">无直链</span>
                </span>
              </template>
            </div>
          </template>
          <div
            v-if="!evidenceFor(row).length && (row.status === 'failed' || row.status === 'error') && (hasRunLogcat || hasRunNetwork)"
            class="hint"
            style="margin: 4px 0 2px"
          >
            失败现场已并入运行级{{ hasRunLogcat && hasRunNetwork ? '日志/域名' : hasRunLogcat ? '日志' : '域名' }}，报告中按节点时间窗归类。
          </div>
          <div class="hint" style="margin-bottom: 4px; margin-top: 8px">节点输出 output</div>
          <pre class="pre-block">{{ row.output ? prettyJson(row.output) : '（无 output）' }}</pre>
        </div>
      </template>
    </el-table-column>
    <el-table-column label="#" width="58">
      <template #default="{ row }"><span class="mono small">{{ row.address }}</span></template>
    </el-table-column>
    <el-table-column label="节点" min-width="190">
      <template #default="{ row }">
        <div class="cell-main" :style="{ paddingLeft: `${row.depth * 16}px` }">
          <TreeGuides :depth="row.depth" :extend="20" />
          {{ row.step_name || row.step_id }}
          <StatusTag v-if="row.depth" tone="blue" style="margin-left: 4px">
            {{ row.subScriptName || '子脚本' }}
          </StatusTag>
          <StatusTag v-if="row.step_id === currentStepId" tone="blue" style="margin-left: 4px"
            >当前</StatusTag
          >
        </div>
        <div class="cell-sub" :style="{ paddingLeft: `${row.depth * 16}px` }">
          {{ row.step_id }} · {{ row.step_type }}
        </div>
      </template>
    </el-table-column>
    <el-table-column label="状态" width="112">
      <template #default="{ row }">
        <StatusTag :tone="stepStatusMeta(row.status).tone">{{ stepStatusMeta(row.status).label }}</StatusTag>
        <StatusTag v-if="row.error?.handled" tone="amber" style="margin-left: 2px">已忽略</StatusTag>
      </template>
    </el-table-column>
    <el-table-column label="条件 / 等待" width="124">
      <template #default="{ row }">
        <div v-if="outcomeFor(row)" class="cond-cell">
          <el-tooltip :content="outcomeFor(row)?.detail || outcomeFor(row)?.label">
            <StatusTag :tone="outcomeFor(row)?.tone ?? 'gray'">{{ outcomeFor(row)?.label }}</StatusTag>
          </el-tooltip>
          <span v-if="waitFor(row) !== null" class="wait-text">
            等待 {{ formatDuration(waitFor(row)) }}
          </span>
        </div>
        <span v-else-if="waitFor(row) !== null" class="wait-text"
          >等待 {{ formatDuration(waitFor(row)) }}</span
        >
        <span v-else class="muted small">—</span>
      </template>
    </el-table-column>
    <el-table-column label="尝试" width="76">
      <template #default="{ row }">
        <span
          v-if="(row.attempts ?? 1) > 1"
          class="retry-chip"
          :title="`共执行 ${row.attempts} 次（首轮 + 重试 ${row.attempts - 1} 次）`"
        >
          重试 {{ row.attempts - 1 }} 次
        </span>
        <span v-else class="muted small">{{ row.attempts ?? 1 }} 次</span>
      </template>
    </el-table-column>
    <el-table-column label="耗时" width="72">
      <template #default="{ row }"
        ><span class="small">{{ formatDuration(row.duration_ms) }}</span></template
      >
    </el-table-column>
    <el-table-column label="错误" min-width="150">
      <template #default="{ row }">
        <el-tooltip v-if="row.error?.message" :content="`${row.error.code ?? ''} ${row.error.message}`">
          <span v-if="stepFailureOwnedByChild(row)" class="muted small">见内部节点</span>
          <span v-else class="small error-text" style="color: var(--red)">{{ row.error.message }}</span>
        </el-tooltip>
        <span v-else class="muted small">—</span>
      </template>
    </el-table-column>
    <template #empty><el-empty description="暂无步骤结果" :image-size="56" /></template>
  </el-table>

  <ImageViewer
    v-if="evidencePreview"
    :urls="evidencePreview.urls"
    :initial-index="evidencePreview.index"
    @close="evidencePreview = null"
  />
</template>

<style scoped>
.cell-main {
  position: relative;
}

.step-evidence {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.step-evidence-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.step-evidence-button {
  padding: 0;
  border: 0;
  background: none;
  color: var(--accent);
  font: inherit;
  cursor: zoom-in;
}

.cond-cell {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
}

.error-text {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wait-text {
  color: var(--cyan, var(--muted));
  font-size: 10.5px;
  white-space: nowrap;
}

.steps-table :deep(.el-table__cell) {
  padding: 6px 0;
}

.steps-table :deep(.el-table__cell .cell) {
  padding: 0 8px;
}

.retry-chip {
  padding: 0 4px;
  border-radius: 4px;
  background: var(--amber-soft);
  color: var(--amber);
  font-size: 10px;
  font-weight: 600;
  white-space: nowrap;
}
</style>
