<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { setAuthToken } from '@/api/client'
import { useDevices } from '@/api/devices'
import { useGlobalActiveRun } from '@/api/runs'
import { useSettings } from '@/api/settings'
import { usePersistentFlag } from '@/composables/usePersistentFlag'
import { useTheme } from '@/composables/useTheme'
import { deviceLabel } from '@/lib/format'
import { LOCAL_PREF_DEFAULTS, LOCAL_PREF_KEYS } from '@/lib/localPrefs'
import { useUiStore } from '@/stores/ui'
import AppStatusBar from '@/components/AppStatusBar.vue'
import CommandPalette from '@/components/CommandPalette.vue'
import SignalIcon from '@/components/SignalIcon.vue'
import { NAV_ITEMS } from '@/navigation'

const APP_VERSION = __APP_VERSION__

const route = useRoute()
const router = useRouter()
const { resolvedTheme, toggleTheme } = useTheme()

const settingsQuery = useSettings()

// 顶栏设备 chip：与状态栏/控制台共用同一份设备缓存（query key 相同，不会额外轮询）。
const ui = useUiStore()
const devicesQuery = useDevices({ refetchInterval: 5000, suppressError: true })
const selectedDevice = computed(
  () => devicesQuery.data.value?.find((device) => device.serial === ui.selectedSerial) ?? null,
)
const deviceChip = computed(() => {
  const device = selectedDevice.value
  if (!device) return null
  const label = deviceLabel(device)
  if (device.state !== 'device') {
    return {
      label,
      state: device.state === 'unauthorized' ? '未授权' : '离线',
      dot: device.state === 'unauthorized' ? 'paused' : 'offline',
    }
  }
  if (device.busy) return { label, state: '占用中', dot: 'busy' }
  return { label, state: '在线', dot: 'online' }
})

// 表格紧凑模式：html.compact-table 由全局样式消费（设置页开关同一 key）。
const compactTable = usePersistentFlag(LOCAL_PREF_KEYS.compactTable, LOCAL_PREF_DEFAULTS.compactTable)
watch(
  compactTable,
  (value) => document.documentElement.classList.toggle('compact-table', value),
  { immediate: true },
)

// 运行中关闭页面二次确认（设置页开关同一 key）。
const confirmBeforeLeave = usePersistentFlag(
  LOCAL_PREF_KEYS.confirmBeforeLeave,
  LOCAL_PREF_DEFAULTS.confirmBeforeLeave,
)
const activeRunQuery = useGlobalActiveRun()

function onBeforeUnload(event: BeforeUnloadEvent): void {
  if (!confirmBeforeLeave.value || !activeRunQuery.data.value?.run) return
  event.preventDefault()
  event.returnValue = ''
}

watch(
  () => settingsQuery.data.value?.effective?.['security.token'],
  (value) => setAuthToken(typeof value === 'string' ? value : ''),
  { immediate: true },
)

const activeNav = computed(() => {
  if (route.path.startsWith('/scripts') || route.path.startsWith('/runs')) return '/scripts'
  if (route.path.startsWith('/recorder')) return '/recorder'
  if (route.path.startsWith('/settings')) return '/settings'
  return '/console'
})

const breadcrumb = computed<string[]>(() => {
  const meta = route.meta.breadcrumb
  const items = Array.isArray(meta) ? meta.map((item) => String(item)) : []
  if (route.name === 'scripts' && route.query.tab === 'runs') return ['脚本', '运行记录']
  return items.length > 0 ? items : ['控制台']
})

const paletteOpen = ref(false)

function navigate(path: string): void {
  if (route.path !== path) void router.push(path)
}

const themeLabel = computed(() => (resolvedTheme.value === 'dark' ? '切换到浅色主题' : '切换到深色主题'))

function onKeydown(event: KeyboardEvent): void {
  if (event.key.toLowerCase() !== 'k' || !(event.metaKey || event.ctrlKey)) return
  // 弹窗/抽屉打开时 layer 在 Element Plus 蒙版之下，先不抢快捷键。
  if (document.querySelector('.el-overlay')) return
  event.preventDefault()
  paletteOpen.value = !paletteOpen.value
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('beforeunload', onBeforeUnload)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('beforeunload', onBeforeUnload)
})
</script>

<template>
  <div class="app-shell">
    <aside class="rail">
      <button
        type="button"
        class="brand"
        aria-label="AutoTest 控制台"
        title="AutoTest 控制台"
        @click="navigate('/console')"
      >
        <span class="brand-mark" aria-hidden="true"><i /><i /><i /></span>
      </button>

      <nav class="nav" aria-label="主导航">
        <button
          v-for="item in NAV_ITEMS"
          :key="item.path"
          type="button"
          :class="['nav-item', { active: activeNav === item.path }]"
          :aria-current="activeNav === item.path ? 'page' : undefined"
          @click="navigate(item.path)"
        >
          <SignalIcon :name="item.icon" />
          <span>{{ item.label }}</span>
        </button>
      </nav>

      <div class="rail-foot">
        <span class="rail-ver" :title="`AutoTest v${APP_VERSION}`">v{{ APP_VERSION }}</span>
      </div>
    </aside>

    <div class="work">
      <header class="topbar">
        <div class="crumb">
          <span>AutoTest</span>
          <template v-for="(item, index) in breadcrumb" :key="`${item}-${index}`">
            <span class="crumb-sep">/</span>
            <strong v-if="index === breadcrumb.length - 1">{{ item }}</strong>
            <span v-else>{{ item }}</span>
          </template>
        </div>

        <button
          type="button"
          class="cmdk"
          aria-keyshortcuts="Meta+K Control+K"
          @click="paletteOpen = true"
        >
          <SignalIcon name="search" :size="14" />
          <span>搜索脚本、运行、设备…</span>
          <kbd>⌘K</kbd>
        </button>

        <div class="topbar-right">
          <button
            v-if="deviceChip"
            type="button"
            class="topbar-devchip"
            :title="`当前设备：${deviceChip.label}`"
            @click="navigate('/console')"
          >
            <span class="dot" :class="deviceChip.dot" />
            <span class="devchip-name">{{ deviceChip.label }}</span>
            <span class="devchip-state">{{ deviceChip.state }}</span>
          </button>
          <button
            type="button"
            class="icon-btn theme-btn"
            :aria-label="themeLabel"
            :title="themeLabel"
            @click="toggleTheme"
          >
            <SignalIcon :name="resolvedTheme === 'dark' ? 'sun' : 'moon'" />
          </button>
        </div>
      </header>

      <main class="content" :class="{ 'is-fill': route.meta.fill === true }">
        <RouterView v-slot="{ Component }">
          <component :is="Component" :key="route.path" />
        </RouterView>
      </main>

      <AppStatusBar @open-palette="paletteOpen = true" />
    </div>

    <CommandPalette v-model:open="paletteOpen" />
  </div>
</template>
