<script setup lang="ts">
// 设置 → 通用：界面（主题/语言 + 本机界面偏好）、启动与连接、运行默认值。
// 本机偏好统一走 localStorage（@/lib/localPrefs + usePersistentFlag），不写后端配置；
// 紧凑表格 / 右栏默认展开由 AppLayout / console 消费同一组 key。
import { ref } from 'vue'

import { usePersistentFlag } from '@/composables/usePersistentFlag'
import { useTheme, type ThemeChoice } from '@/composables/useTheme'
import { LOCAL_PREF_DEFAULTS, LOCAL_PREF_KEYS } from '@/lib/localPrefs'
import AppTabs from '@/components/AppTabs.vue'

import PrefRow from '../PrefRow.vue'
import SettingField from '../SettingField.vue'
import SettingsSection from '../SettingsSection.vue'
import { useSettingsDraftContext } from '../useSettingsDraft'

const { values, entriesFor, sourceOf, configFile, setValue, deleteOverride } = useSettingsDraftContext()

const { theme, setTheme } = useTheme()

const THEME_TABS = [
  { key: 'light', label: '浅色' },
  { key: 'dark', label: '深色' },
  { key: 'system', label: '跟随系统' },
] as const

function onThemeChange(key: string): void {
  if (key === 'light' || key === 'dark' || key === 'system') setTheme(key as ThemeChoice)
}

const language = ref('zh-CN')
const backendHost = typeof window === 'undefined' ? '—' : window.location.host

const rightPanelExpanded = usePersistentFlag(
  LOCAL_PREF_KEYS.rightPanelExpanded,
  LOCAL_PREF_DEFAULTS.rightPanelExpanded,
)
const compactTable = usePersistentFlag(LOCAL_PREF_KEYS.compactTable, LOCAL_PREF_DEFAULTS.compactTable)
const autoConnectLast = usePersistentFlag(
  LOCAL_PREF_KEYS.autoConnectLast,
  LOCAL_PREF_DEFAULTS.autoConnectLast,
)
const confirmBeforeLeave = usePersistentFlag(
  LOCAL_PREF_KEYS.confirmBeforeLeave,
  LOCAL_PREF_DEFAULTS.confirmBeforeLeave,
)
</script>

<template>
  <div class="settings-pane">
    <SettingsSection title="界面" desc="外观与交互偏好，只影响当前浏览器。">
      <PrefRow label="主题" hint="深色适合长时间盯设备；浅色适合投屏演示。">
        <AppTabs
          :model-value="theme"
          :items="THEME_TABS"
          variant="segmented"
          aria-label="主题"
          @update:model-value="onThemeChange"
        />
      </PrefRow>

      <PrefRow label="界面语言" hint="当前版本仅提供简体中文。">
        <el-select v-model="language" size="small" style="width: 180px" aria-label="界面语言">
          <el-option label="简体中文" value="zh-CN" />
          <el-option label="English（规划中）" value="en-US" disabled />
        </el-select>
      </PrefRow>

      <PrefRow label="右侧面板默认展开" hint="进入控制台时保持手动控制面板可见。">
        <el-switch v-model="rightPanelExpanded" size="small" aria-label="右侧面板默认展开" />
      </PrefRow>

      <PrefRow label="紧凑表格" hint="表格行高从 48px 收到 40px，一屏多看 4 行。">
        <el-switch v-model="compactTable" size="small" aria-label="紧凑表格" />
      </PrefRow>
    </SettingsSection>

    <SettingsSection title="启动与连接" desc="打开应用时的自动行为。">
      <PrefRow label="自动连接上次设备" hint="启动后自动选中上次使用的设备。">
        <el-switch v-model="autoConnectLast" size="small" aria-label="自动连接上次设备" />
      </PrefRow>

      <PrefRow label="关闭页面前确认" hint="运行中关闭页面先二次确认，避免误触中断执行。">
        <el-switch v-model="confirmBeforeLeave" size="small" aria-label="关闭页面前确认" />
      </PrefRow>

      <PrefRow label="后端地址" hint="与前端同源，通常无需修改。">
        <el-input
          :model-value="backendHost"
          readonly
          size="small"
          class="code-text"
          aria-label="后端地址"
        />
      </PrefRow>

      <SettingField
        v-for="entry in entriesFor('security')"
        :key="entry.key"
        :entry="entry"
        :model-value="values[entry.key]"
        :source="sourceOf(entry)"
        :readonly="entry.layer === 'bootstrap'"
        :config-file="configFile"
        @update:model-value="setValue(entry.key, $event)"
        @clear="deleteOverride(entry)"
      />
    </SettingsSection>

    <SettingsSection title="运行默认值" desc="新建脚本与运行参数弹窗的初始值；已有脚本不受影响。">
      <SettingField
        v-for="entry in entriesFor('engine')"
        :key="entry.key"
        :entry="entry"
        :model-value="values[entry.key]"
        :source="sourceOf(entry)"
        :readonly="entry.layer === 'bootstrap'"
        :config-file="configFile"
        @update:model-value="setValue(entry.key, $event)"
        @clear="deleteOverride(entry)"
      />
    </SettingsSection>
  </div>
</template>
