<script setup lang="ts">
// 设置页容器：七分组 tab 与 URL 同步、草稿状态（provide 给各 tab）、页头、未保存操作条、
// 快捷键 / 离开确认。各 tab 的界面在 ./tabs/ 下，共用 ./settings.css。
// 分组：通用 / 脚本与运行 / 镜像与显示 / 录制与采集 / 应用组件 / 数据 / 关于；旧 ?tab= key 自动映射。
import { Check, MoreFilled, Refresh, RefreshLeft } from '@element-plus/icons-vue'
import { ElMessageBox } from 'element-plus'
import { computed, defineComponent, h, onBeforeUnmount, onMounted, watch, type Component } from 'vue'
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'

import { describeApiError } from '@/api/client'
import { useSettings } from '@/api/settings'
import AppTabs from '@/components/AppTabs.vue'
import SignalIcon from '@/components/SignalIcon.vue'
import StatusTag from '@/components/StatusTag.vue'
import type { SignalIconName } from '@/components/icons'

import AboutTab from './tabs/AboutTab.vue'
import CaptureTab from './tabs/CaptureTab.vue'
import DataTab from './tabs/DataTab.vue'
import EngineTab from './tabs/EngineTab.vue'
import GeneralTab from './tabs/GeneralTab.vue'
import MirrorTab from './tabs/MirrorTab.vue'
import ToolchainTab from './tabs/ToolchainTab.vue'
import { canonicalTabOf, resolveSettingsTab, SETTINGS_TABS, type SettingsTab } from './lib/settingsTabs'
import { provideSettingsDraft, useSettingsDraft } from './useSettingsDraft'
import './settings.css'

// AppTabs 的 sidebar 项支持 icon 组件；用包装组件把 SignalIcon 的 name 固定下来，
// 这样图标统一走 @/components/SignalIcon.vue（不混用 Element Plus 图标）。
const TAB_ICON_NAMES: Record<SettingsTab, SignalIconName> = {
  general: 'grid',
  engine: 'script',
  mirror: 'phone',
  capture: 'record',
  tools: 'cpu',
  data: 'folder',
  about: 'user',
}

function tabIcon(name: SignalIconName): Component {
  return defineComponent({
    name: `SettingsTabIcon-${name}`,
    setup: () => () => h(SignalIcon, { name, size: 13 }),
  })
}

const TABS = SETTINGS_TABS.map((tab) => ({ ...tab, icon: tabIcon(TAB_ICON_NAMES[tab.key]) }))

const route = useRoute()
const router = useRouter()

const settingsQuery = useSettings()
const draft = useSettingsDraft()
provideSettingsDraft(draft)

const {
  changedKeys,
  showSavebar,
  hasOverrides,
  overrideCount,
  overrideTooltip,
  saveSettings,
  discardChanges,
  resetSettings,
  onMoreCommand,
  savePending,
  resetPending,
} = draft

const settings = computed(() => settingsQuery.data.value ?? null)

// tab 与 URL 同步，便于刷新/深链回测；非法值归一到通用。
const activeTab = computed<SettingsTab>({
  get: () => resolveSettingsTab(route.query.tab),
  set: (tab) => {
    if (route.query.tab === tab) return
    void router.replace({ path: '/settings', query: { ...route.query, tab } })
  },
})

// 旧深链（?tab=execution / toolchain / storage）规范化成新 key，
// 跨页面旧的「设置 → 执行 → 采集」链接仍落到「录制与采集 → 采集」。
watch(
  () => route.query.tab,
  (raw) => {
    const canonical = canonicalTabOf(raw)
    if (!canonical) return
    void router.replace({ path: '/settings', query: { ...route.query, tab: canonical } })
  },
  { immediate: true },
)

function onTabChange(key: string): void {
  activeTab.value = resolveSettingsTab(key)
}

function onGlobalKeydown(event: KeyboardEvent): void {
  if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 's') {
    event.preventDefault()
    if (showSavebar.value && !savePending.value) void saveSettings()
  }
}

function onBeforeUnload(event: BeforeUnloadEvent): void {
  if (!showSavebar.value) return
  event.preventDefault()
  event.returnValue = ''
}

onMounted(() => {
  window.addEventListener('keydown', onGlobalKeydown)
  window.addEventListener('beforeunload', onBeforeUnload)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onGlobalKeydown)
  window.removeEventListener('beforeunload', onBeforeUnload)
})

onBeforeRouteLeave(async () => {
  if (!showSavebar.value) return true
  try {
    await ElMessageBox.confirm(
      `有 ${changedKeys.value.length} 项未保存的改动，离开后会丢失。`,
      '离开设置',
      { type: 'warning', confirmButtonText: '离开', cancelButtonText: '继续编辑' },
    )
    return true
  } catch {
    return false
  }
})
</script>

<template>
  <div class="page">
    <header class="settings-head">
      <h1>设置</h1>
      <p class="settings-head-desc">仅保存在本机 · 修改后即时生效（部分项需重启镜像）</p>
      <span class="spacer" />
      <div class="settings-head-actions">
        <el-tooltip
          v-if="hasOverrides"
          :content="overrideTooltip"
          placement="bottom-end"
          popper-class="settings-override-tooltip"
        >
          <StatusTag tone="blue">{{ overrideCount }} 项覆盖值</StatusTag>
        </el-tooltip>
        <el-button text class="settings-reset" :loading="resetPending" @click="resetSettings">
          <SignalIcon name="refresh" :size="13" />
          恢复默认
        </el-button>
        <el-dropdown trigger="click" placement="bottom-end" @command="onMoreCommand">
          <el-button
            size="small"
            class="page-more"
            :icon="MoreFilled"
            title="更多设置操作"
            aria-label="更多设置操作"
          />
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="reset" :icon="RefreshLeft" :disabled="resetPending">
                恢复默认
              </el-dropdown-item>
              <el-dropdown-item command="reload" :icon="Refresh">重新载入配置文件</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
    </header>

    <div v-if="settingsQuery.isLoading.value" class="card">
      <div class="card-body"><el-skeleton :rows="8" animated /></div>
    </div>
    <el-result
      v-else-if="settingsQuery.isError.value || !settings"
      icon="warning"
      title="设置加载失败"
      :sub-title="describeApiError(settingsQuery.error.value)"
    >
      <template #extra>
        <el-button type="primary" @click="settingsQuery.refetch()">重试</el-button>
      </template>
    </el-result>

    <div v-else class="settings-layout">
      <aside class="settings-nav">
        <div class="settings-nav-title">分组</div>
        <AppTabs
          :model-value="activeTab"
          :items="TABS"
          variant="sidebar"
          aria-label="设置分组"
          @update:model-value="onTabChange"
        />
      </aside>

      <div class="settings-main" :class="{ 'has-unsaved': showSavebar }">
        <GeneralTab v-show="activeTab === 'general'" />
        <EngineTab v-show="activeTab === 'engine'" />
        <MirrorTab v-show="activeTab === 'mirror'" />
        <CaptureTab v-show="activeTab === 'capture'" />
        <ToolchainTab v-show="activeTab === 'tools'" />
        <DataTab v-show="activeTab === 'data'" />
        <AboutTab v-show="activeTab === 'about'" />

        <!-- ============================================================ 未保存操作条 -->
        <div v-if="showSavebar" class="savebar" role="region" aria-label="未保存的设置更改">
          <div class="savebar-summary">
            <div class="savebar-title">
              <span class="savebar-dot" aria-hidden="true" />
              未保存 {{ changedKeys.length }} 项
            </div>
          </div>
          <div class="savebar-actions">
            <el-button size="small" :disabled="savePending" @click="discardChanges">放弃更改</el-button>
            <el-button
              type="primary"
              size="small"
              :icon="Check"
              :loading="savePending"
              title="保存更改（⌘S / Ctrl+S）"
              aria-keyshortcuts="Control+S Meta+S"
              @click="saveSettings"
            >
              保存更改
            </el-button>
            <el-dropdown
              trigger="click"
              placement="top-end"
              :disabled="savePending"
              @command="onMoreCommand"
            >
              <el-button
                size="small"
                class="savebar-more"
                :icon="MoreFilled"
                title="更多：恢复默认 / 重新载入配置文件"
                aria-label="更多设置操作"
              />
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item command="reset" :icon="RefreshLeft" :disabled="resetPending">
                    恢复默认
                  </el-dropdown-item>
                  <el-dropdown-item command="reload" :icon="Refresh">重新载入配置文件</el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 页头「更多」入口：无未保存改动时也能恢复默认 / 重新加载。 */
.page-more {
  width: 26px;
  padding: 0;
  margin-left: 2px;
}
</style>
