<script setup lang="ts">
// 项目管理弹窗：新建 / 改名 / 配色 / 删除（非空项目删除时把成员迁到指定项目或未归类）。
import { computed, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'

import { useCreateProject, useDeleteProject, useUpdateProject } from '@/api/projects'
import type { Project } from '@/types/api'

import { PROJECT_COLOR_OPTIONS, projectTone, UNASSIGNED_LABEL } from './lib/projects'

const props = defineProps<{
  open: boolean
  projects: Project[]
  /** 各项目当前筛选下的脚本数（facets）；未归类 = null。 */
  counts: Map<string | null, number>
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
}>()

/** 删除确认里「移到未归类」的选项值；接口里对应 move_to=none。 */
const UNASSIGNED_MOVE = ''

const createMutation = useCreateProject()
const updateMutation = useUpdateProject()
const deleteMutation = useDeleteProject()

const rows = computed(() =>
  props.projects.map((project) => ({
    project,
    tone: projectTone(project),
    count: props.counts.get(project.id) ?? 0,
  })),
)
const unassignedCount = computed(() => props.counts.get(null) ?? 0)

// 删除确认：非空项目要选成员去哪儿。
const deleteTarget = ref<Project | null>(null)
const moveTo = ref(UNASSIGNED_MOVE)
const deleteOpen = computed({
  get: () => deleteTarget.value !== null,
  set: (value: boolean) => {
    if (!value) deleteTarget.value = null
  },
})
const deletingCount = computed(() =>
  deleteTarget.value ? (props.counts.get(deleteTarget.value.id) ?? 0) : 0,
)
const moveOptions = computed(() =>
  props.projects.filter((project) => project.id !== deleteTarget.value?.id),
)

watch(
  () => props.open,
  (open) => {
    if (!open) deleteTarget.value = null
  },
)

async function createProject(): Promise<void> {
  let name: string
  try {
    const result = await ElMessageBox.prompt('项目名称（名称需唯一，不区分大小写）', '新建项目', {
      confirmButtonText: '创建',
      cancelButtonText: '取消',
      inputPattern: /\S+/,
      inputErrorMessage: '请输入项目名称',
    })
    name = result.value.trim()
  } catch {
    return
  }
  try {
    const project = await createMutation.mutateAsync({ name })
    ElMessage.success(`已创建项目「${project.name}」`)
  } catch {
    // 全局错误提示（重名 409 等）
  }
}

async function rename(project: Project): Promise<void> {
  try {
    const result = await ElMessageBox.prompt('新的项目名称', `重命名「${project.name}」`, {
      confirmButtonText: '保存',
      cancelButtonText: '取消',
      inputValue: project.name,
      inputPattern: /\S+/,
      inputErrorMessage: '请输入项目名称',
    })
    const name = result.value.trim()
    if (name === project.name) return
    await updateMutation.mutateAsync({ id: project.id, name })
    ElMessage.success('已重命名')
  } catch {
    // 取消 / 全局错误提示
  }
}

async function setColor(project: Project, color: string): Promise<void> {
  if (color === project.color) return
  try {
    await updateMutation.mutateAsync({ id: project.id, color })
  } catch {
    // 全局错误提示
  }
}

function askDelete(project: Project): void {
  moveTo.value = UNASSIGNED_MOVE
  deleteTarget.value = project
}

async function confirmDelete(): Promise<void> {
  const project = deleteTarget.value
  if (!project || deleteMutation.isPending.value) return
  try {
    const result = await deleteMutation.mutateAsync({
      id: project.id,
      moveTo: moveTo.value === UNASSIGNED_MOVE ? 'none' : moveTo.value,
    })
    ElMessage.success(
      result.moved > 0 ? `已删除「${project.name}」，${result.moved} 个脚本已迁移` : `已删除「${project.name}」`,
    )
    deleteTarget.value = null
  } catch {
    // 全局错误提示
  }
}
</script>

<template>
  <el-dialog
    :model-value="open"
    title="管理项目"
    width="520px"
    append-to-body
    @update:model-value="(value: boolean) => emit('update:open', value)"
  >
    <p class="hint" style="margin: -6px 0 10px">
      项目只是脚本的归属：一个脚本最多属于一个项目，移动脚本不会改动脚本文件。
    </p>

    <div v-if="rows.length === 0" class="project-empty">
      <span class="hint">还没有项目。</span>
    </div>
    <div v-else class="project-list">
      <div v-for="row in rows" :key="row.project.id" class="project-row">
        <span class="project-dot" :class="row.tone" />
        <span class="project-name" :title="row.project.notes || row.project.name">{{ row.project.name }}</span>
        <span class="project-count">{{ row.count }} 个脚本</span>
        <span class="spacer" />
        <el-select
          :model-value="row.project.color"
          size="small"
          class="project-color"
          aria-label="项目颜色"
          @change="setColor(row.project, $event)"
        >
          <el-option
            v-for="option in PROJECT_COLOR_OPTIONS"
            :key="option.value"
            :value="option.value"
            :label="option.label"
          />
        </el-select>
        <button type="button" class="icon-btn" title="重命名" aria-label="重命名" @click="rename(row.project)">
          改名
        </button>
        <button type="button" class="icon-btn danger" title="删除项目" aria-label="删除项目" @click="askDelete(row.project)">
          删除
        </button>
      </div>
      <div class="project-row is-virtual">
        <span class="project-dot gray" />
        <span class="project-name">{{ UNASSIGNED_LABEL }}</span>
        <span class="project-count">{{ unassignedCount }} 个脚本</span>
      </div>
    </div>

    <template #footer>
      <el-button @click="emit('update:open', false)">关闭</el-button>
      <el-button type="primary" :loading="createMutation.isPending.value" @click="createProject">
        新建项目
      </el-button>
    </template>

    <el-dialog v-model="deleteOpen" title="删除项目" width="400px" append-to-body>
      <p v-if="deletingCount === 0" class="hint">确定删除「{{ deleteTarget?.name }}」？项目里没有脚本。</p>
      <template v-else>
        <p class="hint">「{{ deleteTarget?.name }}」里还有 {{ deletingCount }} 个脚本，删除前先把它们移到：</p>
        <el-select v-model="moveTo" style="width: 100%">
          <el-option :value="UNASSIGNED_MOVE" :label="UNASSIGNED_LABEL" />
          <el-option
            v-for="option in moveOptions"
            :key="option.id"
            :value="option.id"
            :label="option.name"
          />
        </el-select>
      </template>
      <template #footer>
        <el-button @click="deleteTarget = null">取消</el-button>
        <el-button type="danger" :loading="deleteMutation.isPending.value" @click="confirmDelete">
          删除
        </el-button>
      </template>
    </el-dialog>
  </el-dialog>
</template>

<style scoped>
.project-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.project-row {
  display: flex;
  align-items: center;
  gap: 9px;
  min-height: 34px;
  padding: 4px 6px;
  border-radius: 6px;
}

.project-row:hover {
  background: var(--panel-2);
}

.project-row.is-virtual {
  color: var(--muted);
}

.project-name {
  min-width: 0;
  overflow: hidden;
  font-weight: 550;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.project-count {
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 10px;
  white-space: nowrap;
}

.project-color {
  width: 72px;
  flex: none;
}

.icon-btn.danger {
  color: var(--red);
}

.icon-btn.danger:hover {
  background: var(--red-soft);
}

.project-empty {
  padding: 12px 6px;
}
</style>
