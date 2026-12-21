<script lang="ts">
// 模块级标记：右栏「默认展开自动控制」只在本次页面加载后应用一次，
// 避免用户手动切回手动后每次进出控制台都被偏好拽回自动。
let consolePanelDefaultApplied = false
</script>

<script setup lang="ts">
// 控制台：三栏仪表台（设备列 / 镜像台 / 控制面板）+ 前端编排的运行队列。
// 镜像、手动工具、对话框沿用既有实现；本页只做编排与布局。
import { Monitor, Tools } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { computed, defineComponent, h, ref, watch } from 'vue'
import { useRoute, useRouter, type LocationQuery } from 'vue-router'

import { useDevices, useDisconnectDevice } from '@/api/devices'
import { useScript } from '@/api/scripts'
import { useSettings } from '@/api/settings'
import { useRootVariables } from '@/api/variables'
import type { Device, Script } from '@/types/api'
import { useUiStore } from '@/stores/ui'
import { LAST_DEVICE_STORAGE_KEY, LOCAL_PREF_DEFAULTS, LOCAL_PREF_KEYS } from '@/lib/localPrefs'
import { usePersistentFlag } from '@/composables/usePersistentFlag'
import AppTabs from '@/components/AppTabs.vue'
import SignalIcon from '@/components/SignalIcon.vue'
import EmptyState from '@/components/EmptyState.vue'
import type { AppTabItem } from '@/components/appTabs'

import DeviceConnectDialog from '@/features/devices/DeviceConnectDialog.vue'
import DeviceLogcatDrawer from '@/features/devices/DeviceLogcatDrawer.vue'
import DeviceNetworkDrawer from '@/features/devices/DeviceNetworkDrawer.vue'
import ScreenshotDialog from '@/features/devices/ScreenshotDialog.vue'
import type { MirrorUiStatus } from '@/features/mirror/types'
import { scriptNeedsRunParams } from './lib/runParams'
import { useConsoleRunner } from './lib/consoleContext'
import { useConsoleResize } from './composables/useConsoleResize'
import ManualPanel from './ManualPanel.vue'
import MirrorStage from './MirrorStage.vue'
import RunParamsDialog from './RunParamsDialog.vue'
import AutoControlPanel from './components/AutoControlPanel.vue'
import ConsoleRunMonitor from './components/ConsoleRunMonitor.vue'
import ConsoleTransport from './components/ConsoleTransport.vue'
import DeviceColumn from './components/DeviceColumn.vue'
import DeviceDrawer from './components/DeviceDrawer.vue'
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
const disconnectMutation = useDisconnectDevice()

// 本机偏好（设置页同一套 key，不写后端）
const rightPanelExpanded = usePersistentFlag(
  LOCAL_PREF_KEYS.rightPanelExpanded,
  LOCAL_PREF_DEFAULTS.rightPanelExpanded,
)
const autoConnectLast = usePersistentFlag(
  LOCAL_PREF_KEYS.autoConnectLast,
  LOCAL_PREF_DEFAULTS.autoConnectLast,
)

if (!consolePanelDefaultApplied) {
  consolePanelDefaultApplied = true
  // 显式 ?tab= 由下面的 query 处理覆盖；这里只决定「默认」。
  if (rightPanelExpanded.value && !route.query.tab) ui.setConsoleTab('auto')
}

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
const selectedDeviceOnline = computed(() => selectedDevice.value?.state === 'device')

const gridRef = ref<HTMLDivElement | null>(null)
const {
  gridStyle: consoleGridStyle,
  resizing: consoleResizing,
  startDrag: startConsoleResize,
  onDragMove: onConsoleResizeMove,
  endDrag: endConsoleResize,
  resetWidth: resetConsoleWidth,
  onResizerKeydown: onConsoleResizerKeydown,
} = useConsoleResize(gridRef)

const mirrorRef = ref<MirrorStageHandle | null>(null)
const mirrorStatus = ref<MirrorUiStatus>('idle')
const switchingDevice = ref(false)
const streaming = computed(() => mirrorStatus.value === 'streaming')

const connectOpen = ref(false)
const screenshotOpen = ref(false)
const logcatOpen = ref(false)
const networkOpen = ref(false)

// ≤1080 设备抽屉：打开时记录触发按钮，关闭后归还焦点。
const deviceDrawerOpen = ref(false)
let drawerTrigger: HTMLElement | null = null
// 手动面板里的录制抽屉（深链 ?manual=video|record 也会打开）。
const manualDrawer = ref<'video' | 'record' | null>(null)

// ---- 运行编排（runner 由 AppLayout 持有，切页面不中断；这里只消费状态） ----
const runner = useConsoleRunner()
const { paused: runPaused, locked: runLocked, starting: runStarting, monitorVisible } = runner

// 运行仍被跟踪（含暂停）时锁设备切换 / 快捷脚本；暂停只解锁镜像手动干预，不解锁换设备。
const runOngoing = computed(() => runLocked.value || runPaused.value)

// 开始运行（队列或单脚本）时把右栏切到自动控制，和 mockup / 原型一致；
// 暂停后用户可自由切回手动干扰，不再强制切回。从别的页面带着活跃运行回来时也回到自动控制。
watch(
  () => [runOngoing.value, runPaused.value] as const,
  ([ongoing, paused]) => {
    if (ongoing && !paused) ui.setConsoleTab('auto')
  },
  { immediate: true },
)

// 右栏切换图标沿用 Signal 精灵（mockup：键盘 / 闪电）；AppTabs 的 icon 只接收组件。
const KeyboardTabIcon = defineComponent({
  name: 'KeyboardTabIcon',
  render: () => h(SignalIcon, { name: 'keyboard', size: 14 }),
})
const BoltTabIcon = defineComponent({
  name: 'BoltTabIcon',
  render: () => h(SignalIcon, { name: 'bolt', size: 14 }),
})

const consoleTabs = computed<AppTabItem[]>(() => [
  {
    key: 'manual',
    label: '手动控制',
    icon: KeyboardTabIcon,
    // 运行中（未暂停）锁手动控制：契约规定运行中手动操作会被 409 拒绝，
    // 队列衔接窗口设备实际空闲，更不能让 UI 露出可点状态。
    disabled: runLocked.value,
  },
  {
    key: 'auto',
    label: '自动控制',
    icon: BoltTabIcon,
    badge: runOngoing.value
      ? { text: runPaused.value ? '已暂停' : '运行中', tone: runPaused.value ? 'amber' : 'green' }
      : undefined,
  },
])

function setConsoleTab(key: string): void {
  if (key === 'manual' && runLocked.value) return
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
  if (!selectedSerial.value) {
    ElMessage.warning('请先选择一台设备')
    return
  }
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
function readLastDevice(): string | null {
  try {
    return window.localStorage.getItem(LAST_DEVICE_STORAGE_KEY)
  } catch {
    return null
  }
}

function saveLastDevice(serial: string): void {
  try {
    window.localStorage.setItem(LAST_DEVICE_STORAGE_KEY, serial)
  } catch {
    // 隐私模式 / 禁用 storage：只影响下次自动选择
  }
}

watch(
  devices,
  (list) => {
    if (list.length === 0) {
      if (ui.selectedSerial !== null) ui.setSelectedSerial(null)
      return
    }
    if (ui.selectedSerial && list.some((device) => device.serial === ui.selectedSerial)) return
    const remembered = autoConnectLast.value ? readLastDevice() : null
    const preferred =
      remembered && list.some((device) => device.serial === remembered)
        ? remembered
        : list[0].serial
    ui.setSelectedSerial(preferred)
  },
  { immediate: true },
)

watch(selectedSerial, (serial) => {
  if (serial) saveLastDevice(serial)
})

const QUERY_KEYS = ['tab', 'manual', 'script'] as const

function applyQueryState(query: LocationQuery): boolean {
  let consumed = false
  const tab = query.tab
  if (tab === 'manual' || tab === 'auto') {
    // 运行中锁定时 setConsoleTab 会忽略 manual，query 仍算消费掉，避免地址栏反复回填。
    setConsoleTab(tab)
    consumed = true
  }
  const manual = query.manual
  if (manual === 'video' || manual === 'record') {
    if (!runLocked.value) {
      setConsoleTab('manual')
      manualDrawer.value = manual
    }
    consumed = true
  }
  const script = query.script
  if (typeof script === 'string' && script.trim()) {
    ui.setPendingRunScriptId(script)
    if (tab !== 'manual') setConsoleTab('auto')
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
  if (serial === ui.selectedSerial || switchingDevice.value) return
  if (runOngoing.value) {
    ElMessage.warning('运行中不能切换设备，请先停止运行')
    return
  }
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

function openDeviceDrawer(): void {
  drawerTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
  deviceDrawerOpen.value = true
}

function onDeviceDrawerClosed(): void {
  deviceDrawerOpen.value = false
  drawerTrigger?.focus()
  drawerTrigger = null
}

async function disconnectDevice(device: Device): Promise<void> {
  try {
    await ElMessageBox.confirm(`断开 ${device.serial}？`, '断开网络设备', {
      type: 'warning',
      confirmButtonText: '断开',
      cancelButtonText: '取消',
    })
  } catch {
    return
  }
  try {
    await disconnectMutation.mutateAsync(device.serial)
    ElMessage.success(`已断开 ${device.serial}`)
    refreshDevices()
  } catch {
    // 全局错误提示
  }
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

function openMirrorSettings(): void {
  void router.push({ path: '/settings', query: { tab: 'mirror' } })
}
</script>

<template>
  <div class="console-page">
    <div
      ref="gridRef"
      class="console-grid"
      :class="{ 'is-resizing': consoleResizing !== null }"
      :style="consoleGridStyle"
    >
      <!-- 左列：设备列表 / 运行监控 -->
      <aside class="console-devcol">
        <ConsoleRunMonitor v-if="monitorVisible" :device-name="selectedDeviceName" />
        <DeviceColumn
          v-else
          :devices="devices"
          :selected-serial="selectedSerial"
          :loading="devicesQuery.isFetching.value"
          :locked="runOngoing"
          @select="selectDevice"
          @connect="openConnect"
          @refresh="refreshDevices"
          @run-script="requestSingleRun"
          @open-scripts="openScripts"
          @disconnect="disconnectDevice"
        />
      </aside>

      <!-- 中列：镜像台（运行控制条悬浮在舞台左下角） -->
      <section class="console-stagecol">
        <MirrorStage
          v-if="selectedDevice"
          ref="mirrorRef"
          :key="selectedDevice.serial"
          :serial="selectedDevice.serial"
          :token="token"
          :selected-device="selectedDevice"
          :run-locked="runLocked"
          :run-paused="runPaused"
          :run-busy="runLocked"
          @refresh-devices="refreshDevices"
          @status="handleMirrorStatus"
          @screenshot="openScreenshot"
          @open-device-drawer="openDeviceDrawer"
          @open-settings="openMirrorSettings"
        >
          <template #stage-overlay>
            <ConsoleTransport />
          </template>
        </MirrorStage>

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
            :drawer-request="manualDrawer"
            @hierarchy="openHierarchy"
            @logcat="openLogcat"
            @network="openNetwork"
            @refresh-devices="refreshDevices"
            @drawer-close="manualDrawer = null"
          />
          <EmptyState
            v-else-if="ui.consoleTab === 'manual'"
            compact
            :icon="Tools"
            title="手动控制不可用"
            description="选择或连接一台设备后，可在这里输入文本、拉起应用和打开设备工具。"
          >
            <template #actions>
              <el-button size="small" @click="openConnect">连接设备</el-button>
            </template>
          </EmptyState>

          <AutoControlPanel
            v-else
            :serial="selectedSerial"
            @open-run="openRun"
            @open-all-runs="openAllRuns"
            @open-scripts="openScripts"
          />
        </div>
      </aside>

      <!-- 列宽拖拽手柄：覆盖在列边界上，不占布局宽度 -->
      <div
        class="console-resizer console-resizer-left"
        :class="{ 'is-active': consoleResizing === 'left' }"
        role="separator"
        aria-orientation="vertical"
        aria-label="调整设备列宽度（左右方向键微调，双击恢复默认）"
        tabindex="0"
        title="拖动调整设备列宽度，双击恢复默认"
        @pointerdown="startConsoleResize('left', $event)"
        @pointermove="onConsoleResizeMove"
        @pointerup="endConsoleResize"
        @pointercancel="endConsoleResize"
        @lostpointercapture="endConsoleResize"
        @dblclick="resetConsoleWidth('left')"
        @keydown="onConsoleResizerKeydown('left', $event)"
      />
      <div
        class="console-resizer console-resizer-right"
        :class="{ 'is-active': consoleResizing === 'right' }"
        role="separator"
        aria-orientation="vertical"
        aria-label="调整控制列宽度（左右方向键微调，双击恢复默认）"
        tabindex="0"
        title="拖动调整控制列宽度，双击恢复默认"
        @pointerdown="startConsoleResize('right', $event)"
        @pointermove="onConsoleResizeMove"
        @pointerup="endConsoleResize"
        @pointercancel="endConsoleResize"
        @lostpointercapture="endConsoleResize"
        @dblclick="resetConsoleWidth('right')"
        @keydown="onConsoleResizerKeydown('right', $event)"
      />
    </div>

    <DeviceDrawer
      :open="deviceDrawerOpen"
      :devices="devices"
      :selected-serial="selectedSerial"
      :loading="devicesQuery.isFetching.value"
      :locked="runOngoing"
      @close="deviceDrawerOpen = false"
      @closed="onDeviceDrawerClosed"
      @select="selectDevice"
      @connect="openConnect"
      @refresh="refreshDevices"
      @run-script="requestSingleRun"
      @open-scripts="openScripts"
      @disconnect="disconnectDevice"
    />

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