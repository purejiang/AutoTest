<script setup lang="ts">
// 设置 → 通用：外观（本机偏好）+ 运行默认值（engine.*，新建脚本/运行参数初值）
// + 访问与安全（访问令牌，改后需重启后端）。
import { ref } from 'vue'

import { useTheme, type ThemeChoice } from '@/composables/useTheme'
import StatusTag from '@/components/StatusTag.vue'

import RestartHint from '../RestartHint.vue'
import SettingField from '../SettingField.vue'
import { useSettingsDraftContext } from '../useSettingsDraft'

const { values, entriesFor, sourceOf, configFile, setValue, deleteOverride } = useSettingsDraftContext()

const { theme, setTheme } = useTheme()

const THEME_CHOICES = [
  { value: 'light', label: '浅色', note: '当前工作区风格' },
  { value: 'dark', label: '深色', note: '夜间 / 低光环境' },
  { value: 'system', label: '跟随系统', note: '自动匹配系统外观' },
] as const

const language = ref('zh-CN')
</script>

<template>
  <div class="settings-pane">
    <section class="card settings-card">
      <div class="card-head">
        <h2>外观</h2>
        <span class="card-hint" title="切换只影响当前浏览器，不写入后端配置；顶部栏主题按钮与此同步。">
          即时预览 · 仅本机
        </span>
      </div>
      <div class="card-body">
        <div class="theme-choices">
          <button
            v-for="choice in THEME_CHOICES"
            :key="choice.value"
            type="button"
            class="theme-choice"
            :class="{ active: theme === choice.value }"
            :data-theme-choice="choice.value"
            @click="setTheme(choice.value as ThemeChoice)"
          >
            <span class="theme-preview" aria-hidden="true">
              <span class="tp-rail" />
              <span class="tp-body" />
            </span>
            <strong>{{ choice.label }}</strong>
            <small>{{ choice.note }}</small>
          </button>
        </div>
        <div class="language-row">
          <div class="field-label">
            界面语言
            <StatusTag tone="gray">仅简体中文</StatusTag>
          </div>
          <el-select v-model="language" size="small" class="language-select">
            <el-option label="简体中文（zh-CN）" value="zh-CN" />
            <el-option label="English（规划中）" value="en-US" disabled />
          </el-select>
          <div class="hint">完整中英双语需要抽取全站文案，放到后续版本；本版先保留入口。</div>
        </div>
      </div>
    </section>

    <section class="card settings-card">
      <div class="card-head">
        <h2>运行默认值</h2>
        <span class="card-hint" title="只作为新建脚本与运行参数弹窗的初值；已有脚本单独保存自己的设置。">
          新建脚本与运行参数弹窗的初值
        </span>
      </div>
      <div class="card-body settings-rows">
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
      </div>
    </section>

    <section class="card settings-card">
      <div class="card-head">
        <h2>访问与安全</h2>
        <RestartHint detail="访问令牌修改后需要重启后端；对外暴露服务时建议设置。" />
      </div>
      <div class="card-body settings-rows">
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
      </div>
    </section>
  </div>
</template>