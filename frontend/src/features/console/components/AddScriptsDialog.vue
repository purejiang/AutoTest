<script setup lang="ts">
// 添加脚本到运行队列：可多选、带搜索、按项目分组、已在队列里的置灰。
// - 默认只列启用的脚本（禁用的后端会拒绝运行）；「显示已禁用」只用于查看，禁用项不可勾选；
// - 列表按「页」累加加载（首屏 50 条，底部「加载更多」），保证脚本超过一页后仍能翻到任何脚本；
//   单次请求上限 500（后端 MAX_LIMIT），超过时提示用搜索缩小范围。
import { computed, ref, watch } from 'vue'

import { useProjects } from '@/api/projects'
import { useScripts } from '@/api/scripts'
import { orderedSelection } from '@/lib/orderedSelection'
import type { Script } from '@/types/api'
import SignalIcon from '@/components/SignalIcon.vue'

import { groupByProject, type ScriptProjectGroup } from '@/features/scripts/lib/projects'

const PAGE_SIZE = 50
const MAX_LOADED = 500

const props = defineProps<{
  open: boolean
  /** 当前队列里的 scriptId（置灰用）。 */
  queuedIds: string[]
}>()

const emit = defineEmits<{
  close: []
  add: [scripts: Script[]]
}>()

const searchInput = ref('')
const search = ref('')
const limit = ref(PAGE_SIZE)
const showDisabled = ref(false)
const selected = ref<Set<string>>(new Set())
let searchTimer: ReturnType<typeof setTimeout> | null = null

const projectsQuery = useProjects()
const projects = computed(() => projectsQuery.data.value ?? [])

const scriptsQuery = useScripts(
  computed(() => ({
    query: search.value,
    limit: limit.value,
    offset: 0,
    enabled: showDisabled.value ? 'all' : 'true',
  })),
)
const scripts = computed<Script[]>(() => scriptsQuery.data.value?.items ?? [])
const total = computed(() => scriptsQuery.data.value?.total ?? 0)
const queued = computed(() => new Set(props.queuedIds))
const groups = computed<ScriptProjectGroup[]>(() => groupByProject(scripts.value, projects.value))

function isPickable(script: Script): boolean {
  return !queued.value.has(script.id) && script.enabled !== false
}

const selectable = computed(() => scripts.value.filter(isPickable))
const allSelected = computed(
  () => selectable.value.length > 0 && selectable.value.every((script) => selected.value.has(script.id)),
)
const selectedCount = computed(() => selectable.value.filter((script) => selected.value.has(script.id)).length)
/** 还有多少条没加载出来（total 大于已加载条数）。 */
const remaining = computed(() => Math.max(0, total.value - scripts.value.length))
const capped = computed(() => remaining.value > 0 && limit.value >= MAX_LOADED)

watch(searchInput, (value) => {
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    search.value = value.trim()
    limit.value = PAGE_SIZE
  }, 250)
})

watch(showDisabled, () => {
  // 数据集变了，勾选只保留仍然可选项。
  const pickable = new Set(selectable.value.map((script) => script.id))
  selected.value = new Set([...selected.value].filter((id) => pickable.has(id)))
})

watch(
  () => props.open,
  (open) => {
    if (!open) return
    searchInput.value = ''
    search.value = ''
    limit.value = PAGE_SIZE
    showDisabled.value = false
    selected.value = new Set()
  },
)

function loadMore(): void {
  limit.value = Math.min(MAX_LOADED, limit.value + PAGE_SIZE)
}

function toggle(script: Script): void {
  if (!isPickable(script)) return
  const next = new Set(selected.value)
  if (next.has(script.id)) next.delete(script.id)
  else next.add(script.id)
  selected.value = next
}

function toggleAll(): void {
  selected.value = allSelected.value ? new Set() : new Set(selectable.value.map((script) => script.id))
}

/** 组头：全选 / 取消全选本组（按列表顺序追加到已选集合末尾）。 */
function toggleGroup(group: ScriptProjectGroup): void {
  const ids = group.scripts.filter(isPickable).map((script) => script.id)
  const everySelected = ids.length > 0 && ids.every((id) => selected.value.has(id))
  const next = new Set(selected.value)
  for (const id of ids) {
    if (everySelected) next.delete(id)
    else next.add(id)
  }
  selected.value = next
}

function groupSelectedCount(group: ScriptProjectGroup): number {
  return group.scripts.filter((script) => selected.value.has(script.id)).length
}

function confirm(): void {
  // selected 是 Set，保持勾选先后顺序；直接 filter 会被重排成列表顺序。
  const picked = orderedSelection([...selected.value], scripts.value)
  if (picked.length === 0) return
  emit('add', picked)
  emit('close')
}

function scriptMeta(script: Script): string {
  const steps = script.step_count ?? script.data?.steps?.length ?? 0
  const vars = script.variable_count ?? Object.keys(script.data?.variables ?? {}).length
  return `${steps} 步 · ${vars > 0 ? `${vars} 变量` : '无变量'}`
}
</script>

<template>
  <el-dialog
    :model-value="open"
    title="添加脚本到队列"
    width="520px"
    append-to-body
    @update:model-value="(value: boolean) => !value && emit('close')"
  >
    <p class="console-hint" style="margin: -6px 0 10px">
      可多选，按勾选顺序加入队列（全选按列表顺序），失败即停；已在队列里的脚本置灰。
    </p>

    <el-input v-model="searchInput" size="small" placeholder="搜索脚本名称" clearable />

    <div class="scripts-pick-head">
      <span class="console-hint">{{ scripts.length }} / {{ total }} 个脚本</span>
      <span class="spacer" />
      <el-checkbox v-model="showDisabled" size="small">显示已禁用</el-checkbox>
    </div>

    <div class="console-queue-pick-list">
      <template v-for="group in groups" :key="group.projectId ?? '__unassigned'">
        <div
          class="console-queue-group"
          role="button"
          tabindex="0"
          :title="groupSelectedCount(group) > 0 ? '取消全选本项目' : '全选本项目'"
          @click="toggleGroup(group)"
          @keydown.enter.prevent="toggleGroup(group)"
        >
          <SignalIcon name="folder" :size="10" class="qg-icon" />
          <span class="qg-name">{{ group.name }}</span>
          <span class="qg-count">{{ group.scripts.length }}</span>
          <span class="qg-action">{{ groupSelectedCount(group) > 0 ? '取消全选' : '全选' }}</span>
        </div>
        <div
          v-for="script in group.scripts"
          :key="script.id"
          :class="[
            'console-queue-pick',
            { 'is-queued': queued.has(script.id), 'is-disabled': script.enabled === false },
          ]"
          role="button"
          tabindex="0"
          :title="script.enabled === false ? '脚本已禁用，不能运行；先在脚本页重新启用' : undefined"
          @click="toggle(script)"
          @keydown.enter.prevent="toggle(script)"
          @keydown.space.prevent="toggle(script)"
        >
          <el-checkbox
            :model-value="selected.has(script.id)"
            :disabled="!isPickable(script)"
            @click.stop
            @change="toggle(script)"
          />
          <span style="flex: 1; min-width: 0">
            <span class="qp-name">{{ script.name || script.id }}</span>
            <span class="qp-meta">{{ scriptMeta(script) }}</span>
          </span>
          <span v-if="script.enabled === false" class="q-queued">已禁用</span>
          <span v-else-if="queued.has(script.id)" class="q-queued">已在队列</span>
        </div>
      </template>

      <p v-if="scriptsQuery.isPending.value" class="console-hint">加载中…</p>
      <p v-else-if="scripts.length === 0" class="console-hint">
        {{ showDisabled ? '没有匹配的脚本' : '没有匹配的脚本（已禁用的默认不显示）' }}
      </p>
    </div>

    <!-- 放在滚动区外：不用滚到底也能看到「还有多少没加载」。 -->
    <div v-if="remaining > 0" class="scripts-load-row">
      <span v-if="capped" class="console-hint">仅显示前 {{ MAX_LOADED }} 个，请用搜索缩小范围</span>
      <button v-else type="button" class="console-inline-link" @click="loadMore">
        加载更多（还有 {{ remaining }} 个）
      </button>
    </div>

    <template #footer>
      <div class="console-dialog-foot">
        <el-button size="small" text :disabled="selectable.length === 0" @click="toggleAll">
          {{ allSelected ? '取消全选' : '全选' }}
        </el-button>
        <span class="spacer" />
        <span class="console-hint">已选 {{ selectedCount }} 项 · 按勾选顺序入队</span>
        <el-button size="small" @click="emit('close')">取消</el-button>
        <el-button size="small" type="primary" :disabled="selectedCount === 0" @click="confirm">
          加入队列
        </el-button>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.scripts-pick-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 26px;
  margin-top: 6px;
}

.console-queue-group {
  position: sticky;
  top: 0;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 7px;
  height: 26px;
  padding: 0 8px;
  background: var(--panel);
  color: var(--muted);
  font-size: 10.5px;
  font-weight: 600;
  cursor: pointer;
  user-select: none;
}

.console-queue-group:hover {
  color: var(--ink);
}

/* 分组头是容器信息：中性文件夹图标，不用颜色（颜色留给类型 / 状态）。 */
.qg-icon {
  flex: none;
  color: var(--muted-2);
}

.qg-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.qg-count {
  color: var(--muted-2);
  font-family: var(--mono);
  font-weight: 400;
}

.qg-action {
  color: var(--accent);
  font-weight: 500;
  opacity: 0;
  transition: opacity 160ms var(--ease-out, ease-out);
}

.console-queue-group:hover .qg-action,
.console-queue-group:focus-visible .qg-action {
  opacity: 1;
}

.console-queue-pick.is-disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.scripts-load-row {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 26px;
  margin-top: 6px;
  font-size: 11.5px;
}
</style>
