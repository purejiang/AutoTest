<script setup lang="ts">
// 设置 → 关于：版本 / 构建 / 后端 health（adb、存储、目录）/ 日志与诊断入口。
// 诊断 = 把前端版本 + 后端 health + 关键目录拼成 JSON 复制到剪贴板（纯前端，无新接口）；
// 「检查更新」没有后端接口，本版 disabled 并说明。
import { ElMessage } from 'element-plus'
import { computed } from 'vue'

import { describeApiError } from '@/api/client'
import { useHealth } from '@/api/settings'
import { copyText } from '@/lib/clipboard'
import { formatDateTime } from '@/lib/format'
import Notice from '@/components/Notice.vue'
import SignalIcon from '@/components/SignalIcon.vue'
import StatusTag from '@/components/StatusTag.vue'

const APP_VERSION = __APP_VERSION__
const APP_COMMIT = __APP_COMMIT__
const APP_BUILD_TIME = __APP_BUILD_TIME__

const healthQuery = useHealth()
const health = healthQuery.data

const backendOrigin = typeof window === 'undefined' ? '—' : window.location.origin
const logFile = computed(() =>
  health.value?.data_dir ? `${health.value.data_dir}/autotest.log` : '—',
)
const diagDir = computed(() => (health.value?.data_dir ? `${health.value.data_dir}/diag` : '—'))

async function copyDiagnostics(): Promise<void> {
  const payload = {
    generated_at: new Date().toISOString(),
    frontend: {
      version: APP_VERSION,
      commit: APP_COMMIT,
      build_time: APP_BUILD_TIME,
      origin: backendOrigin,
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
    <section class="card settings-card about-hero">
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

    <section class="card settings-card">
      <div class="card-head">
        <h2>版本信息</h2>
        <span class="card-hint" title="前端版本/提交/构建时间由构建时注入；后端版本与构建来自 /api/health。">
          前端 · 后端
        </span>
        <StatusTag :tone="health?.status === 'ok' ? 'green' : health ? 'amber' : 'gray'">
          {{ health?.status === 'ok' ? '后端已连接' : health ? '后端降级' : '后端未知' }}
        </StatusTag>
      </div>
      <div class="card-body">
        <div class="kv">
          <span>前端版本</span><strong class="code-text">{{ APP_VERSION }}</strong>
        </div>
        <div class="kv">
          <span>前端提交</span><strong class="code-text">{{ APP_COMMIT }}</strong>
        </div>
        <div class="kv">
          <span>页面构建</span><strong>{{ formatDateTime(APP_BUILD_TIME) }}</strong>
        </div>
        <div class="kv">
          <span>后端版本</span><strong class="code-text">{{ health?.version ?? '—' }}</strong>
        </div>
        <div class="kv">
          <span>后端构建</span>
          <strong class="code-text">
            {{ health?.build?.commit ?? '未知' }}{{ health?.build?.dirty ? ' (+未提交改动)' : '' }} ·
            {{ formatDateTime(health?.build?.built_at) }}
          </strong>
        </div>
        <div class="kv">
          <span>配置优先级</span><strong>默认 &lt; 配置文件 &lt; 环境变量</strong>
        </div>
      </div>
    </section>

    <section class="card settings-card">
      <div class="card-head">
        <h2>环境与诊断</h2>
        <span class="card-hint" title="后端 /api/health 的实时结果；缓存 5 秒。">后端 · adb · 存储 · 目录</span>
        <el-button size="small" :loading="healthQuery.isFetching.value" @click="healthQuery.refetch()">
          <SignalIcon name="refresh" :size="12" />
          刷新
        </el-button>
      </div>
      <div class="card-body">
        <el-skeleton v-if="healthQuery.isLoading.value" :rows="3" animated />
        <Notice v-else-if="healthQuery.isError.value || !health" severity="warning" title="后端未连接">
          {{ describeApiError(healthQuery.error.value) }}
        </Notice>
        <template v-else>
          <div class="kv">
            <span>后端地址</span><strong class="code-text">{{ backendOrigin }}</strong>
          </div>
          <div class="kv">
            <span>状态</span>
            <strong>
              <StatusTag :tone="health.status === 'ok' ? 'green' : 'amber'">
                {{ health.status === 'ok' ? '正常' : health.status }}
              </StatusTag>
            </strong>
          </div>
          <div class="kv">
            <span>存储状态</span><strong class="code-text">{{ health.db }}</strong>
          </div>
          <div class="kv">
            <span>adb</span>
            <strong class="code-text">
              {{ health.adb?.path || '—' }}
              {{ health.adb?.version ? `· ${health.adb.version}` : '' }}
              · 在线设备 {{ health.adb?.devices ?? 0 }}
            </strong>
          </div>
          <div class="kv">
            <span>数据目录</span><strong class="code-text">{{ health.data_dir }}</strong>
          </div>
          <div class="kv">
            <span>脚本目录</span><strong class="code-text">{{ health.scripts_dir ?? '—' }}</strong>
          </div>
          <div class="kv">
            <span>配置文件</span><strong class="code-text">{{ health.config_file ?? '—' }}</strong>
          </div>
          <div class="kv">
            <span>日志文件</span><strong class="code-text">{{ logFile }}</strong>
          </div>
          <div class="kv">
            <span>镜像诊断数据</span><strong class="code-text">{{ diagDir }}</strong>
          </div>
          <div class="diagnostics-actions">
            <el-button size="small" @click="copyDiagnostics">
              <SignalIcon name="copy" :size="12" />
              复制诊断信息
            </el-button>
            <span class="hint">把版本、构建、health 与目录复制到剪贴板，便于反馈问题。</span>
          </div>
        </template>
      </div>
    </section>
  </div>
</template>