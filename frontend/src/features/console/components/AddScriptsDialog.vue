<script setup lang="ts">
// 添加脚本到运行队列：可多选、带搜索、已在队列里的置灰。
// 列表按「页」累加加载（首屏 50 条，底部「加载更多」），保证脚本超过一页后仍能翻到任何脚本；
// 单次请求上限 500（后端 MAX_LIMIT），超过时提示用搜索缩小范围。
import { computed, ref, watch } from 'vue'

import { useScripts } from '@/api/scripts'
import { orderedSelection } from '@/lib/orderedSelection'
import type { Script } from '@/types/api'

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
const selected = ref<Set<string>>(new Set())
let searchTimer: ReturnType<typeof setTimeout> | null = null

const scriptsQuery = useScripts(
  computed(() => ({ query: search.value, limit: limit.value, offset: 0 })),
)
const scripts = computed<Script[]>(() => scriptsQuery.data.value?.items ?? [])
const total = computed(() => scriptsQuery.data.value?.total ?? 0)
const queued = computed(() => new Set(props.queuedIds))

const selectable = computed(() => scripts.value.filter((script) => !queued.value.has(script.id)))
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

watch(
  () => props.open,
  (open) => {
    if (!open) return
    searchInput.value = ''
    search.value = ''
    limit.value = PAGE_SIZE
    selected.value = new Set()
  },
)

function loadMore(): void {
  limit.value = Math.min(MAX_LOADED, limit.value + PAGE_SIZE)
}

function toggle(script: Script): void {
  if (queued.value.has(script.id)) return
  const next = new Set(selected.value)
  if (next.has(script.id)) next.delete(script.id)
  else next.add(script.id)
  selected.value = next
}

function toggleAll(): void {
  selected.value = allSelected.value ? new Set() : new Set(selectable.value.map((script) => script.id))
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
  const vars = Object.keys(script.data?.variables ?? {}).length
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

    <div class="console-queue-pick-list">
      <div
        v-for="script in scripts"
        :key="script.id"
        :class="['console-queue-pick', { 'is-queued': queued.has(script.id) }]"
        role="button"
        tabindex="0"
        @click="toggle(script)"
        @keydown.enter.prevent="toggle(script)"
        @keydown.space.prevent="toggle(script)"
      >
        <el-checkbox
          :model-value="selected.has(script.id)"
          :disabled="queued.has(script.id)"
          @click.stop
          @change="toggle(script)"
        />
        <span style="flex: 1; min-width: 0">
          <span class="qp-name">{{ script.name || script.id }}</span>
          <span class="qp-meta">{{ scriptMeta(script) }}</span>
        </span>
        <span v-if="queued.has(script.id)" class="q-queued">已在队列</span>
      </div>

      <p v-if="scriptsQuery.isPending.value" class="console-hint">加载中…</p>
      <p v-else-if="scripts.length === 0" class="console-hint">没有匹配的脚本</p>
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
.scripts-load-row {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 26px;
  margin-top: 6px;
  font-size: 11.5px;
}
</style>