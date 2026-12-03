<script setup lang="ts">
// 控制台：三栏仪表台（设备列 / 镜像台 / 控制面板）+ 前端编排的运行队列。
// 镜像、手动工具、对话框沿用 Phase 1 之前的实现；本页只做编排与布局。
import { MagicStick, Monitor, Tools } from '@element-plus/icons-vue'
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter, type LocationQuery } from 'vue-router'

import { useDevices } from '@/api/devices'
import { useScript } from '@/api/scripts'
import { useSettings } from '@/api/settings'
import { useRootVariables } from '@/api/variables'
import type { Device, Script } from '@/types/api'
import { useUiStore } from '@/stores/ui'
import AppTabs from '@/components/AppTabs.vue'
import EmptyState from '@/components/EmptyState.vue'
import type { AppTabItem } from '@/components/appTabs'

import DeviceConnectDialog from '@/features/devices/DeviceConnectDialog.vue'
import DeviceLogcatDrawer from '@/features/devices/DeviceLogcatDrawer.vue'
import DeviceNetworkDrawer from '@/features/devices/DeviceNetworkDrawer.vue'
import ScreenshotDialog from '@/features/devices/ScreenshotDialog.vue'
import type { MirrorUiStatus } from '@/features/mirror/types'
import { scriptNeedsRunParams } from './lib/runParams'
import { provideConsoleRunner } from './lib/consoleContext'
import { useQueueRunner } from './composables/useQueueRunner'
import ManualPanel from './ManualPanel.vue'
import MirrorStage from './MirrorStage.vue'
import RunParamsDialog from './RunParamsDialog.vue'
import AutoControlPanel from './components/AutoControlPanel.vue'
import ConsoleRunMonitor from './components/ConsoleRunMonitor.vue'
import ConsoleTransport from './components/ConsoleTransport.vue'
import DeviceColumn from './components/DeviceColumn.vue'
import './console.css'

interface MirrorStageHandle {
  stopMirror: () => Promise<void>
  openHierarchy: () => void
  getCanvas: () => HTMLCanvasElement | null
  getOverlayCanvas: () => HTMLCanvasElement | null
}

const route = useRoute()
const router = useRouter()
const ui = useUiStore()

const devicesQuery = useDevices({ refetchInterval: 5000 })
const settingsQuery = useSettings()

const devices = computed<Device[]>(() => devicesQuery.data.value ?? [])

const token = computed(() => {
  const value = settingsQuery.data.value?.effective?.['security.token']
  return typeof value === 'string' ? value : ''
})

const selectedSerial = computed(() => ui.selectedSerial)
const selectedDevice = computed<Device | null>(
  () => devices.value.find((device) => device.serial === ui.selectedSerial) ?? null,
)
const selectedDeviceName = computed(() => {
  const device = selectedDevice.value
  if (!device) return selectedSerial.value
  return [device.brand, device.model].filter(Boolean).join(' ') || device.serial
})

const mirrorRef = ref<MirrorStageHandle | null>(null)
const mirrorStatus = ref<MirrorUiStatus>('idle')
const switchingDevice = ref(false)
const streaming = computed(() => mirrorStatus.value === 'streaming')

const connectOpen = ref(false)
const screenshotOpen = ref(false)
const logcatOpen = ref(false)
const networkOpen = ref(false)

// ---- 运行编排（唯一一份：队列 + 单脚本 + 监控 + 控制） ----
const runner = useQueueRunner({ serial: selectedSerial })
provideConsoleRunner(runner)
const { active: runActive, paused: runPaused, starting: runStarting, monitorVisible } = runner

const runLocked = computed(() => runActive.value && !runPaused.value)

const consoleTabs = computed<AppTabItem[]>(() => [
  { key: 'manual', label: '手动控制', icon: Tools },
  {
    key: 'auto',
    label: '自动控制',
    icon: MagicStick,
    badge: runActive.value || runStarting.value
      ? { text: runPaused.value ? '已暂停' : '运行中', tone: runPaused.value ? 'amber' : 'green' }
      : undefined,
  },
])

function setConsoleTab(key: string): void {
  if (key === 'manual' || key === 'auto') ui.setConsoleTab(key)
}

// ---- 单脚本运行（快捷脚本 / 脚本页「运行」） ----
const runParamsOpen = ref(false)
const runParamsScript = ref<Script | null>(null)
const rootQuery = useRootVariables()
const rootVariables = computed<Record<string, string>>(() => rootQuery.data.value?.variables ?? {})
const pendingScriptId = computed(() => ui.pendingRunScriptId ?? undefined)
const pendingScriptQuery = useScript(pendingScriptId)

function requestSingleRun(script: Script | null): void {
  if (!script) return
  if (!selectedSerial.value) return
  if (scriptNeedsRunParams(script)) {
    runParamsScript.value = script
    runParamsOpen.value = true
    return
  }
  void runner.startSingleScript(script)
}

watch(
  () => pendingScriptQuery.data.value,
  (script) => {
    if (!ui.pendingRunScriptId || !script) return
    ui.setPendingRunScriptId(null)
    ui.setConsoleTab('auto')
    requestSingleRun(script)
  },
)

function closeRunParams(): void {
  runParamsOpen.value = false
  runParamsScript.value = null
}

function startFromRunParams(variables: Record<string, string>): void {
  const script = runParamsScript.value
  if (!script) return
  runParamsOpen.value = false
  void runner.startSingleScript(script, variables)
}

// ---- 设备选择 ----
watch(
  devices,
  (list) => {
    if (list.length === 0) {
      if (ui.selectedSerial !== null) ui.setSelectedSerial(null)
      return
    }
    if (!ui.selectedSerial || !list.some((device) => device.serial === ui.selectedSerial)) {
      ui.setSelectedSerial(list[0].serial)
    }
  },
  { immediate: true },
)

const QUERY_KEYS = ['tab', 'manual', 'script'] as const

function applyQueryState(query: LocationQuery): boolean {
  let consumed = false
  const tab = query.tab
  if (tab === 'manual' || tab === 'auto') {
    ui.setConsoleTab(tab)
    consumed = true
  }
  const manual = query.manual
  if (
    manual === 'video' ||
    manual === 'record' ||
    manual === 'text' ||
    manual === 'app' ||
    manual === 'tools'
  ) {
    ui.setManualTab(manual)
    consumed = true
  }
  const script = query.script
  if (typeof script === 'string' && script.trim()) {
    ui.setPendingRunScriptId(script)
    if (tab !== 'manual') ui.setConsoleTab('auto')
    consumed = true
  }
  return consumed
}

watch(
  () => route.query,
  (query) => {
    if (!applyQueryState(query)) return
    const rest: LocationQuery = { ...query }
    for (const key of QUERY_KEYS) delete rest[key]
    void router.replace({ path: route.path, query: rest, hash: route.hash })
  },
  { immediate: true },
)

watch(selectedDevice, (device) => {
  if (device) return
  screenshotOpen.value = false
  logcatOpen.value = false
  networkOpen.value = false
})

async function selectDevice(serial: string): Promise<void> {
  if (serial === ui.selectedSerial || switchingDevice.value || runLocked.value) return
  switchingDevice.value = true
  try {
    if (mirrorStatus.value !== 'idle') {
      try {
        await mirrorRef.value?.stopMirror()
      } catch {
        // 停止失败不阻塞切换，卸载时 useMirrorSession 仍会清理会话
      }
    }
    ui.setSelectedSerial(serial)
    mirrorStatus.value = 'idle'
  } finally {
    switchingDevice.value = false
  }
}

function refreshDevices(): void {
  void devicesQuery.refetch()
}

function handleMirrorStatus(status: MirrorUiStatus): void {
  mirrorStatus.value = status
}

function getMirrorCanvas(): HTMLCanvasElement | null {
  return mirrorRef.value?.getCanvas() ?? null
}

function getMirrorOverlayCanvas(): HTMLCanvasElement | null {
  return mirrorRef.value?.getOverlayCanvas() ?? null
}

function openScreenshot(): void {
  if (!selectedDevice.value) return
  screenshotOpen.value = true
  logcatOpen.value = false
  networkOpen.value = false
}

function openHierarchy(): void {
  if (!selectedDevice.value) return
  mirrorRef.value?.openHierarchy()
}

function openLogcat(): void {
  if (!selectedDevice.value) return
  logcatOpen.value = true
  screenshotOpen.value = false
  networkOpen.value = false
}

function openNetwork(): void {
  if (!selectedDevice.value) return
  networkOpen.value = true
  screenshotOpen.value = false
  logcatOpen.value = false
}

function openConnect(): void {
  connectOpen.value = true
}

function openRun(runId: number): void {
  void router.push(`/runs/${runId}`)
}

function openAllRuns(): void {
  void router.push({ path: '/scripts', query: { tab: 'runs' } })
}

function openScripts(): void {
  void router.push('/scripts')
}

</script>

<template>
  <div class="console-page">
    <div class="console-grid">
      <!-- 左列：设备列表 / 运行监控 -->
      <aside class="console-devcol">
        <ConsoleRunMonitor v-if="monitorVisible" />
        <DeviceColumn
          v-else
          :devices="devices"
          :selected-serial="selectedSerial"
          :loading="devicesQuery.isFetching.value"
          :locked="runActive || runStarting"
          @select="selectDevice"
          @connect="openConnect"
          @refresh="refreshDevices"
          @run-script="requestSingleRun"
          @open-scripts="openScripts"
        />
      </aside>

      <!-- 中列：镜像台 + 左下运行控制条 -->
      <section class="console-stagecol">
        <MirrorStage
          v-if="selectedDevice"
          ref="mirrorRef"
          :key="selectedDevice.serial"
          :serial="selectedDevice.serial"
          :token="token"
          :devices="devices"
          :selected-device="selectedDevice"
          :run-locked="runLocked"
          :run-paused="runPaused"
          @select-device="selectDevice"
          @connect-device="openConnect"
          @refresh-devices="refreshDevices"
          @disconnect-device="refreshDevices"
          @status="handleMirrorStatus"
          @screenshot="openScreenshot"
        />

        <div v-else-if="devicesQuery.isPending.value" class="console-stage-empty">
          <el-skeleton :rows="5" animated style="width: min(420px, 100%)" />
        </div>

        <EmptyState
          v-else
          :icon="Monitor"
          title="还没有可用的设备"
          description="用 USB 连接并授权调试，或连接一台网络设备后开始镜像与手动控制。"
        >
          <template #actions>
            <el-button type="primary" @click="openConnect">连接设备</el-button>
            <el-button :loading="devicesQuery.isFetching.value" @click="refreshDevices">
              刷新设备
            </el-button>
          </template>
        </EmptyState>

        <ConsoleTransport />
      </section>

      <!-- 右列：手动 / 自动控制 -->
      <aside class="console-controlcol">
        <div class="console-mode-head">
          <AppTabs
            :model-value="ui.consoleTab"
            :items="consoleTabs"
            variant="segmented"
            aria-label="控制台功能"
            @update:model-value="setConsoleTab"
          />
        </div>

        <div class="console-control-body" :class="{ 'is-auto': ui.consoleTab === 'auto' }">
          <ManualPanel
            v-if="ui.consoleTab === 'manual' && selectedDevice"
            :key="selectedDevice.serial"
            :serial="selectedDevice.serial"
            :device="selectedDevice"
            :streaming="streaming"
            :get-source="getMirrorCanvas"
            :get-overlay="getMirrorOverlayCanvas"
            @hierarchy="openHierarchy"
            @logcat="openLogcat"
            @network="openNetwork"
            @refresh-devices="refreshDevices"
          />
          <EmptyState
            v-else-if="ui.consoleTab === 'manual'"
            compact
            :icon="Tools"
            title="手动控制不可用"
            description="选择或连接一台设备后，可在这里录制、输入文本和拉起应用。"
          >
            <template #actions>
              <el-button size="small" @click="openConnect">连接设备</el-button>
            </template>
          </EmptyState>

          <AutoControlPanel
            v-else
            :serial="selectedSerial"
            :device-name="selectedDeviceName"
            @open-run="openRun"
            @open-all-runs="openAllRuns"
            @open-scripts="openScripts"
          />
        </div>
      </aside>
    </div>

    <DeviceConnectDialog :open="connectOpen" @close="connectOpen = false" @connected="refreshDevices" />
    <ScreenshotDialog
      :serial="selectedSerial"
      :open="screenshotOpen"
      @close="screenshotOpen = false"
    />
    <DeviceLogcatDrawer :serial="selectedSerial" :open="logcatOpen" @close="logcatOpen = false" />
    <DeviceNetworkDrawer :serial="selectedSerial" :open="networkOpen" @close="networkOpen = false" />
    <RunParamsDialog
      :open="runParamsOpen"
      :script="runParamsScript"
      :device-serial="selectedSerial"
      :root-variables="rootVariables"
      :starting="runStarting"
      @close="closeRunParams"
      @start="startFromRunParams"
    />
  </div>
</template>

<style scoped>
.console-page {
  min-width: 0;
}

.console-stage-empty {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  padding: 28px;
}

.console-stagecol {
  position: relative;
}
</style>