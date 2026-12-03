<script setup lang="ts">
// 设置 → 关于：应用标识、版本 / 构建 / 运行环境、后端 health（adb、存储、目录）与诊断入口。
// 诊断 = 前端版本 + 后端 health + 关键目录拼成 JSON 复制到剪贴板（纯前端，无新接口）。
// 「检查更新」没有后端接口，本版 disabled 并说明；原型里的文档/反馈/许可链接没有真实地址，未做。
import { ElMessage } from 'element-plus'
import { computed } from 'vue'

import { describeApiError } from '@/api/client'
import { useHealth } from '@/api/settings'
import { copyText } from '@/lib/clipboard'
import { formatDateTime } from '@/lib/format'
import Notice from '@/components/Notice.vue'
import SignalIcon from '@/components/SignalIcon.vue'
import StatusTag from '@/components/StatusTag.vue'

import PrefRow from '../PrefRow.vue'
import SettingsSection from '../SettingsSection.vue'

const APP_VERSION = __APP_VERSION__
const APP_COMMIT = __APP_COMMIT__
const APP_BUILD_TIME = __APP_BUILD_TIME__

const healthQuery = useHealth()
const health = healthQuery.data

const backendHost = typeof window === 'undefined' ? '—' : window.location.host
const logFile = computed(() => (health.value?.data_dir ? `${health.value.data_dir}/autotest.log` : '—'))
const diagDir = computed(() => (health.value?.data_dir ? `${health.value.data_dir}/diag` : '—'))

// 浏览器/系统信息：只读展示，帮助定位「只在某浏览器出现」的问题。
const runtimeLabel = computed(() => {
  if (typeof navigator === 'undefined') return '—'
  const ua = navigator.userAgent
  const browsers: Array<{ re: RegExp; name: string }> = [
    { re: /Edg\/([\d.]+)/, name: 'Edge' },
    { re: /Chrome\/([\d.]+)/, name: 'Chrome' },
    { re: /Firefox\/([\d.]+)/, name: 'Firefox' },
    { re: /Version\/([\d.]+).*Safari/, name: 'Safari' },
  ]
  const browser = browsers.find((item) => item.re.test(ua))
  const browserVersion = browser ? (browser.re.exec(ua)?.[1] ?? '').split('.')[0] : ''
  const os = /Mac OS X ([\d_.]+)/.exec(ua)?.[1]?.replace(/_/g, '.')
  const windows = /Windows NT ([\d.]+)/.exec(ua)?.[1]
  const platform = os ? `macOS ${os}` : windows ? `Windows ${windows}` : 'Linux'
  return [browser ? `${browser.name} ${browserVersion}`.trim() : '浏览器', platform].join(' · ')
})

async function copyDiagnostics(): Promise<void> {
  const payload = {
    generated_at: new Date().toISOString(),
    frontend: {
      version: APP_VERSION,
      commit: APP_COMMIT,
      build_time: APP_BUILD_TIME,
      origin: backendHost,
      runtime: runtimeLabel.value,
      user_agent: typeof navigator === 'undefined' ? '' : navigator.userAgent,
    },
    backend: health.value ?? null,
    paths: {
      log_file: logFile.value,
      mirror_diagnostics: diagDir.value,
    },
  }
  const ok = await copyText(JSON.stringify(payload, null, 2))
  if (ok) ElMessage.success('诊断信息已复制到剪贴板')
  else ElMessage.warning('复制失败，请检查浏览器剪贴板权限')
}
</script>

<template>
  <div class="settings-pane">
    <section class="card about-hero">
      <div class="about-brand">
        <span class="about-logo" aria-hidden="true"><SignalIcon name="console" :size="20" /></span>
        <div class="about-title">
          <strong>AutoTest</strong>
          <span class="hint">Android 自动化测试工作台 · 本地优先、无云端依赖</span>
        </div>
        <el-tooltip
          content="本版未接入更新接口，版本随安装包升级；此处只展示当前版本。"
          placement="top-end"
        >
          <span class="update-anchor" title="本版未接入更新接口，版本随安装包升级">
            <el-button size="small" disabled>
              <SignalIcon name="refresh" :size="12" />
              检查更新
            </el-button>
          </span>
        </el-tooltip>
      </div>
    </section>

    <SettingsSection title="版本信息" desc="前后端随应用一起发布，版本号一致；构建信息由构建时注入。">
      <template #actions>
        <StatusTag :tone="health?.status === 'ok' ? 'green' : health ? 'amber' : 'gray'">
          {{ health?.status === 'ok' ? '后端已连接' : health ? '后端降级' : '后端未知' }}
        </StatusTag>
      </template>

      <PrefRow label="版本" :hint="`前后端随应用一起发布；后端版本 ${health?.version ?? '—'}。`">
        <span class="settings-value">{{ APP_VERSION }}</span>
        <StatusTag tone="gray">前后端一致</StatusTag>
      </PrefRow>

      <PrefRow
        label="构建"
        :hint="`页面构建 ${formatDateTime(APP_BUILD_TIME)}；后端构建 ${health?.build?.commit ?? '未知'}。`"
      >
        <span class="settings-value">{{ APP_COMMIT }}</span>
      </PrefRow>

      <PrefRow label="后端" hint="与前端同源；状态来自 /api/health（缓存 5 秒）。">
        <span class="settings-value">{{ backendHost }}</span>
        <StatusTag :tone="health?.status === 'ok' ? 'green' : health ? 'amber' : 'gray'">
          {{ health?.status === 'ok' ? '已连接' : health ? '降级' : '未知' }}
        </StatusTag>
      </PrefRow>

      <PrefRow label="运行环境" hint="当前浏览器与操作系统；只影响本机界面，不写入配置。">
        <span class="settings-value">{{ runtimeLabel }}</span>
        <StatusTag tone="gray">本地</StatusTag>
      </PrefRow>
    </SettingsSection>

    <SettingsSection title="环境与诊断" desc="后端 /api/health 的实时结果与关键目录，用于排查环境问题。">
      <template #actions>
        <el-button size="small" :loading="healthQuery.isFetching.value" @click="healthQuery.refetch()">
          <SignalIcon name="refresh" :size="12" />
          刷新
        </el-button>
      </template>

      <el-skeleton v-if="healthQuery.isLoading.value" :rows="3" animated />
      <Notice v-else-if="healthQuery.isError.value || !health" severity="warning" title="后端未连接">
        {{ describeApiError(healthQuery.error.value) }}
      </Notice>
      <template v-else>
        <PrefRow label="存储状态" hint="SQLite 数据库与数据目录可写性。">
          <span class="settings-value">{{ health.db }}</span>
        </PrefRow>
        <PrefRow label="ADB" hint="可执行文件路径、版本与在线设备数。">
          <span class="settings-value">
            {{ health.adb?.path || '—' }}
            {{ health.adb?.version ? `· ${health.adb.version}` : '' }}
            · 设备 {{ health.adb?.devices ?? 0 }}
          </span>
        </PrefRow>
        <PrefRow label="数据目录" hint="运行记录、产物与 SQLite 数据库。">
          <span class="settings-value">{{ health.data_dir }}</span>
        </PrefRow>
        <PrefRow label="脚本目录" hint="JSON 脚本与子脚本。">
          <span class="settings-value">{{ health.scripts_dir ?? '—' }}</span>
        </PrefRow>
        <PrefRow label="配置文件" hint="设置覆盖值（默认 &lt; 配置文件 &lt; 环境变量）。">
          <span class="settings-value">{{ health.config_file ?? '—' }}</span>
        </PrefRow>
        <PrefRow label="日志文件" hint="后端日志（5MB × 4 轮转）。">
          <span class="settings-value">{{ logFile }}</span>
        </PrefRow>
        <PrefRow label="镜像诊断数据" hint="镜像性能 JSONL（按天切分，用于分析卡顿/不跟手）。">
          <span class="settings-value">{{ diagDir }}</span>
        </PrefRow>
        <div class="diagnostics-actions">
          <el-button size="small" @click="copyDiagnostics">
            <SignalIcon name="copy" :size="12" />
            复制诊断信息
          </el-button>
          <span class="hint">把版本、构建、health 与目录复制到剪贴板，便于反馈问题。</span>
        </div>
      </template>
    </SettingsSection>
  </div>
</template>