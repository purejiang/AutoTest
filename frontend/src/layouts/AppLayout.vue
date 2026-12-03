<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { setAuthToken } from '@/api/client'
import { useSettings } from '@/api/settings'
import { useTheme } from '@/composables/useTheme'
import AppStatusBar from '@/components/AppStatusBar.vue'
import CommandPalette from '@/components/CommandPalette.vue'
import SignalIcon from '@/components/SignalIcon.vue'
import { NAV_ITEMS } from '@/navigation'

const APP_VERSION = __APP_VERSION__

const route = useRoute()
const router = useRouter()
const { resolvedTheme, toggleTheme } = useTheme()

const settingsQuery = useSettings()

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

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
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
