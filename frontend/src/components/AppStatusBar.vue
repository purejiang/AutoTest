<script setup lang="ts">
// 状态栏容器：把健康 / 当前设备 / 活跃运行三个只读数据源拼成展示层 props。
// 运行以服务端 /api/runs/active 为准（刷新后仍正确），不依赖控制台页面是否挂载。
import { computed } from 'vue'
import { useRouter } from 'vue-router'

import { useDevices } from '@/api/devices'
import { useGlobalActiveRun } from '@/api/runs'
import { useHealth } from '@/api/settings'
import { deviceLabel, formatDateTime, runProgress } from '@/lib/format'
import { useUiStore } from '@/stores/ui'

import StatusBarView from './StatusBarView.vue'
import type { StatusBarDeviceState, StatusBarHealth, StatusBarRun } from './statusBar'

const emit = defineEmits<{ 'open-palette': [] }>()

const router = useRouter()
const ui = useUiStore()

const healthQuery = useHealth()
// 状态栏每 5s 轮询，后端离线时不要反复弹全局错误；离线状态由状态栏自己显示。
const devicesQuery = useDevices({ refetchInterval: 5000, suppressError: true })
const activeRunQuery = useGlobalActiveRun()

const host = computed(() => (typeof window === 'undefined' ? '' : window.location.host))

const healthState = computed<StatusBarHealth>(() => {
  if (healthQuery.isPending.value) return 'loading'
  const data = healthQuery.data.value
  if (healthQuery.isError.value || !data) return 'offline'
  return data.status === 'ok' ? 'ok' : 'degraded'
})

const healthLines = computed<string[]>(() => {
  const data = healthQuery.data.value
  const frontendBuild = (() => {
    try {
      return formatDateTime(__APP_BUILD_TIME__)
    } catch {
      return __APP_BUILD_TIME__
    }
  })()
  if (!data) {
    return ['后端未连接：请确认 127.0.0.1:8787 已启动']
  }
  return [
    `状态：${data.status}`,
    `后端版本：${data.version} · 提交 ${data.build?.commit ?? '未知'}${data.build?.dirty ? ' (+未提交改动)' : ''}`,
    `前端版本：${__APP_VERSION__} · 提交 ${__APP_COMMIT__} · 构建 ${frontendBuild}`,
    `存储：${data.db}`,
    `adb：${data.adb?.path ?? '—'} ${data.adb?.version ?? ''}`,
    `配置文件：${data.config_file ?? '—'}`,
    `脚本目录：${data.scripts_dir ?? '—'}`,
    `数据目录：${data.data_dir}`,
  ]
})

const selectedDevice = computed(
  () => devicesQuery.data.value?.find((device) => device.serial === ui.selectedSerial) ?? null,
)

const deviceName = computed(() =>
  selectedDevice.value ? deviceLabel(selectedDevice.value) : ui.selectedSerial,
)

const deviceState = computed<StatusBarDeviceState>(() => {
  if (!ui.selectedSerial) return 'none'
  const device = selectedDevice.value
  if (!device) return 'offline'
  if (device.state !== 'device') return device.state === 'unauthorized' ? 'unauthorized' : 'offline'
  if (device.busy) return 'busy'
  return 'online'
})

const run = computed<StatusBarRun | null>(() => {
  const active = activeRunQuery.data.value?.run
  if (!active) return null
  // step_index 是 0-based 下标；统一走 runProgress，和列表/详情显示同一个“第几个”。
  const progress = runProgress(active)
  return {
    name: active.script_name || `运行 #${active.id}`,
    status: active.status,
    stepIndex: progress.current,
    totalSteps: progress.total,
  }
})

function openHealth(): void {
  void router.push({ path: '/settings', query: { tab: 'about' } })
}
</script>

<template>
  <StatusBarView
    :health="healthState"
    :health-lines="healthLines"
    :host="host"
    :device-label="deviceName"
    :device-state="deviceState"
    :run="run"
    @open-health="openHealth"
    @open-palette="emit('open-palette')"
  />
</template>
