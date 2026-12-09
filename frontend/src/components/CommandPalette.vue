<script setup lang="ts">
// 命令面板：一个入口（⌘K），三类命令（导航 / 外观 / 脚本搜索）。
// 规则在 commandPalette.ts；这里只做渲染、键盘、焦点与路由/主题动作。
import { watchDebounced } from '@vueuse/core'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useRouter } from 'vue-router'

import { useScripts } from '@/api/scripts'
import { useTheme } from '@/composables/useTheme'
import type { Script } from '@/types/api'

import SignalIcon from './SignalIcon.vue'
import {
  filterCommands,
  groupCommands,
  stepIndex,
  NAV_COMMANDS,
  type PaletteCommand,
} from './commandPalette'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ 'update:open': [value: boolean] }>()

const router = useRouter()
const { toggleTheme } = useTheme()

const panelRef = ref<HTMLElement | null>(null)
const inputRef = ref<HTMLInputElement | null>(null)

const queryInput = ref('')
const query = ref('')
const scriptQuery = ref('')
const activeIndex = ref(0)

watch(queryInput, (value) => {
  query.value = value
  activeIndex.value = 0
})

// 只有脚本搜索走防抖；命令过滤是即时的，输入立即有反馈。
watchDebounced(
  queryInput,
  (value) => {
    scriptQuery.value = value.trim()
  },
  { debounce: 250 },
)

const scriptsQuery = useScripts(
  computed(() => ({ query: scriptQuery.value, limit: 8, offset: 0 })),
  { enabled: computed(() => props.open && scriptQuery.value.length > 0) },
)

const scripts = computed<Script[]>(() => scriptsQuery.data.value?.items ?? [])

const scriptCommands = computed<PaletteCommand[]>(() => {
  // 清空输入后不要展示上一次的缓存结果（250ms 防抖期间和禁用 query 时都会残留）。
  if (!scriptQuery.value || !query.value.trim()) return []
  return scripts.value.map((script) => {
    const steps = script.step_count ?? script.data?.steps?.length ?? 0
    const hints = [steps > 0 ? `${steps} 节点` : '', script.enabled === false ? '已禁用' : ''].filter(Boolean)
    return {
      id: `script-${script.id}`,
      group: '脚本' as const,
      label: script.name || `脚本 ${script.id}`,
      hint: hints.length > 0 ? hints.join(' · ') : undefined,
      icon: 'script' as const,
      action: { kind: 'navigate' as const, path: `/scripts/${encodeURIComponent(script.id)}` },
    }
  })
})

const commands = computed(() => filterCommands([...NAV_COMMANDS, ...scriptCommands.value], query.value))
const groups = computed(() => groupCommands(commands.value))
const activeCommand = computed<PaletteCommand | null>(() => commands.value[activeIndex.value] ?? null)
const activeId = computed(() =>
  activeCommand.value ? `palette-option-${activeCommand.value.id}` : undefined,
)

const searching = computed(
  () => query.value.trim().length > 0 && scriptsQuery.isFetching.value && scripts.value.length === 0,
)
const scriptError = computed(() => query.value.trim().length > 0 && scriptsQuery.isError.value)

function close(): void {
  emit('update:open', false)
}

function execute(command: PaletteCommand | null = activeCommand.value): void {
  if (!command) return
  close()
  if (command.action.kind === 'theme') {
    toggleTheme()
    return
  }
  void router.push(command.action.path)
}

function move(delta: number): void {
  const focusInList =
    document.activeElement instanceof HTMLElement &&
    document.activeElement.classList.contains('pcmd')
  activeIndex.value = stepIndex(commands.value.length, activeIndex.value, delta)
  // Tab 已经把焦点放到选项上时，方向键要同步焦点，否则回车执行的是旧选项。
  if (focusInList) {
    void nextTick(() => {
      const id = activeId.value
      if (id) document.getElementById(id)?.focus()
    })
  }
}

function setActive(command: PaletteCommand): void {
  const index = commands.value.findIndex((item) => item.id === command.id)
  if (index >= 0) activeIndex.value = index
}

function onInputKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter') return
  event.preventDefault()
  execute()
}

function trapTab(event: KeyboardEvent): void {
  const root = panelRef.value
  if (!root) return
  const focusable = Array.from(root.querySelectorAll<HTMLElement>('input, button')).filter(
    (element) => !element.hasAttribute('disabled'),
  )
  if (focusable.length === 0) return
  const first = focusable[0]
  const last = focusable[focusable.length - 1]
  const active = document.activeElement as HTMLElement | null
  if (event.shiftKey && active === first) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && active === last) {
    event.preventDefault()
    first.focus()
  }
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    close()
    return
  }
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    move(1)
    return
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault()
    move(-1)
    return
  }
  if (event.key === 'Tab') trapTab(event)
}

watch(
  activeId,
  async (id) => {
    if (!id) return
    await nextTick()
    document.getElementById(id)?.scrollIntoView?.({ block: 'nearest' })
  },
  { flush: 'post' },
)

// 打开时记住焦点、锁背景滚动、清空输入并聚焦；关闭时还原。
let previousFocus: HTMLElement | null = null
let previousOverflow = ''

onBeforeUnmount(() => {
  // 组件理论上常驻；保险起见把滚动锁还原，避免热更新/异常卸载后页面无法滚动。
  document.body.style.overflow = previousOverflow
})

watch(
  () => props.open,
  async (open) => {
    if (open) {
      previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
      previousOverflow = document.body.style.overflow
      document.body.style.overflow = 'hidden'
      queryInput.value = ''
      query.value = ''
      scriptQuery.value = ''
      activeIndex.value = 0
      await nextTick()
      inputRef.value?.focus()
      return
    }
    document.body.style.overflow = previousOverflow
    previousFocus?.focus?.()
    previousFocus = null
  },
  { immediate: true },
)
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="palette-wrap" @click.self="close">
      <div
        ref="panelRef"
        class="palette"
        role="dialog"
        aria-modal="true"
        aria-labelledby="palette-title"
        @keydown="onKeydown"
      >
        <h2 id="palette-title" class="visually-hidden">命令面板</h2>

        <div class="p-in">
          <SignalIcon name="search" />
          <input
            ref="inputRef"
            v-model="queryInput"
            type="text"
            placeholder="搜索页面、脚本、命令…"
            autocomplete="off"
            spellcheck="false"
            role="combobox"
            aria-haspopup="listbox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-autocomplete="list"
            :aria-activedescendant="activeId"
            @keydown="onInputKeydown"
          />
          <kbd>esc</kbd>
        </div>

        <div id="palette-list" class="p-list" role="listbox" aria-label="命令">
          <template v-for="group in groups" :key="group.name">
            <div class="p-group">{{ group.name }}</div>
            <button
              v-for="command in group.items"
              :id="`palette-option-${command.id}`"
              :key="command.id"
              type="button"
              role="option"
              :class="['pcmd', { sel: command.id === activeCommand?.id }]"
              :aria-selected="command.id === activeCommand?.id"
              @mousemove="setActive(command)"
              @click="execute(command)"
            >
              <SignalIcon :name="command.icon" :size="14" />
              <span>{{ command.label }}</span>
              <span v-if="command.hint" class="hint">{{ command.hint }}</span>
            </button>
          </template>

          <p v-if="groups.length === 0 && !searching && !scriptError" class="p-empty">
            没有匹配的命令
          </p>
          <p v-if="searching" class="p-hint">搜索中…</p>
          <p v-if="scriptError" class="p-hint">脚本搜索失败，只显示命令</p>
        </div>

        <div class="p-foot">
          <span>↑↓ 选择</span>
          <span>↵ 打开</span>
          <span>esc 关闭</span>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.palette-wrap {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding-top: 11vh;
  background: var(--scrim);
  backdrop-filter: blur(3px);
}

.palette {
  width: min(600px, 92vw);
  overflow: hidden;
  border: 1px solid var(--line-strong);
  border-radius: var(--r-lg);
  background: var(--panel-2);
  box-shadow: var(--shadow-2);
  animation: palette-pop var(--d2) var(--ease-out);
}

.p-in {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 46px;
  padding: 0 14px;
  border-bottom: 1px solid var(--line);
  color: var(--muted);
}

.p-in input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--ink);
  font-size: 13px;
}

.p-in input::placeholder {
  color: var(--muted-2);
}

.p-list {
  max-height: min(520px, 60vh);
  overflow: auto;
  padding: 6px;
}

.p-group {
  padding: 7px 9px 4px;
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
}

.pcmd {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  height: 36px;
  padding: 0 9px;
  border: 0;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--ink-2);
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}

.pcmd .signal-ic {
  color: var(--muted);
}

.pcmd:hover,
.pcmd.sel {
  background: var(--accent-soft);
  color: var(--ink);
}

.pcmd:hover .signal-ic,
.pcmd.sel .signal-ic {
  color: var(--accent);
}

.pcmd .hint {
  margin-left: auto;
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 10px;
}

.p-empty {
  margin: 12px 9px;
  color: var(--muted-2);
  font-size: 12px;
}

.p-hint {
  margin: 6px 9px;
  color: var(--muted-2);
  font-size: 11px;
}

.p-foot {
  display: flex;
  gap: 14px;
  padding: 8px 12px;
  border-top: 1px solid var(--line);
  color: var(--muted-2);
  font-size: 10px;
}

@keyframes palette-pop {
  from {
    opacity: 0;
    transform: translateY(-6px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .palette {
    animation: none;
  }
}
</style>
