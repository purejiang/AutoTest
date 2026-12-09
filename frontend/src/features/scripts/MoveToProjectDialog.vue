<script setup lang="ts">
// 「移动到项目」弹窗：把选中的脚本归入某个项目（或移回未归类）。单条失败不影响其他。
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'

import { useBulkUpdateScripts } from '@/api/scripts'
import type { Project } from '@/types/api'

import { projectTone, UNASSIGNED_LABEL } from './lib/projects'

const props = defineProps<{
  open: boolean
  ids: string[]
  projects: Project[]
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  done: [moved: number]
}>()

/** '' = 未归类；否则为项目 id。 */
const target = ref('')
const bulkUpdate = useBulkUpdateScripts()

watch(
  () => props.open,
  (open) => {
    if (!open) return
    // 只有一个项目时直接默认选它，少点一次。
    target.value = props.projects.length === 1 ? props.projects[0]!.id : ''
  },
)

const pending = computed(() => bulkUpdate.isPending.value)

async function confirm(): Promise<void> {
  if (props.ids.length === 0 || pending.value) return
  try {
    const result = await bulkUpdate.mutateAsync({ ids: props.ids, project_id: target.value || null })
    const failed = result.failed.length
    if (result.updated > 0) {
      const name = target.value
        ? (props.projects.find((project) => project.id === target.value)?.name ?? '项目')
        : UNASSIGNED_LABEL
      ElMessage.success(`已把 ${result.updated} 个脚本移到「${name}」`)
    }
    if (failed > 0) ElMessage.warning(`${failed} 个脚本移动失败：${result.failed[0]?.message ?? ''}`)
    emit('done', result.updated)
    emit('update:open', false)
  } catch {
    // 全局错误提示
  }
}
</script>

<template>
  <el-dialog
    :model-value="open"
    title="移动到项目"
    width="420px"
    append-to-body
    @update:model-value="(value: boolean) => emit('update:open', value)"
  >
    <p class="hint" style="margin: -6px 0 10px">
      把选中的 {{ ids.length }} 个脚本归入项目；移动只改归属，脚本文件与子脚本引用都不受影响。
    </p>
    <el-select v-model="target" style="width: 100%" size="default" aria-label="目标项目">
      <el-option value="" :label="UNASSIGNED_LABEL" />
      <el-option v-for="project in projects" :key="project.id" :value="project.id" :label="project.name">
        <span class="move-option">
          <span class="project-dot" :class="projectTone(project)" />
          {{ project.name }}
        </span>
      </el-option>
    </el-select>
    <template #footer>
      <el-button @click="emit('update:open', false)">取消</el-button>
      <el-button type="primary" :loading="pending" :disabled="ids.length === 0" @click="confirm">
        移动
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.move-option {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}
</style>
