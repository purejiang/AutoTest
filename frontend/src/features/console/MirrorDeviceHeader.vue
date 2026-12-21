<script setup lang="ts">
// 镜像台单行头部（对齐 v0.3 mockup 42px）：
// 左「设备状态点 + 名称 + 问号设备信息 + serial + 实时镜像」，右「设备（窄窗）/ 显示 / 重连 / 断开」。
// 设备切换只走左列（或 ≤1080 的设备抽屉）；显示菜单只放四个高频特效开关、
// 脚本触控回显、预览特效与更多显示设置。设备信息由名称右侧问号弹窗承载（悬停预览 / 点击固定）。
import { FullScreen, QuestionFilled, ScaleToOriginal } from '@element-plus/icons-vue'
import { onClickOutside, useEventListener } from '@vueuse/core'
import { computed, onBeforeUnmount, ref } from 'vue'

import { useDeviceInfo, useMirrorStatus } from '@/api/devices'
import type { Device } from '@/types/api'
import SignalIcon from '@/components/SignalIcon.vue'
import StatusTag from '@/components/StatusTag.vue'

import type { DisplayPrefName } from '../mirror/lib/displayPrefs'

const props = withDefaults(
  defineProps<{
    serial: string
    selectedDevice: Device | null
    idle: boolean
    starting: boolean
    streaming: boolean
    displayPrefs: Record<DisplayPrefName, boolean>
    scriptEffect: boolean
    fullscreen?: boolean
  }>(),
  { selectedDevice: null, fullscreen: false },
)

const emit = defineEmits<{
  'update-pref': [name: DisplayPrefName, value: boolean]
  'update-script-effect': [value: boolean]
  'preview-effects': []
  'open-settings': []
  'open-device-drawer': []
  'refresh-mirror': []
  'stop-mirror': []
  'toggle-fullscreen': []
}>()

const displayOpen = ref(false)
const displayWrapRef = ref<HTMLDivElement | null>(null)
const displayBtnRef = ref<HTMLButtonElement | null>(null)

onClickOutside(displayWrapRef, () => {
  displayOpen.value = false
})

// 设备信息弹窗：悬停即展示，点击固定；点击外部或 Esc 关闭。
const infoOpen = ref(false)
const infoPinned = ref(false)
const infoWrapRef = ref<HTMLDivElement | null>(null)
const infoBtnRef = ref<HTMLButtonElement | null>(null)
let infoTimer: ReturnType<typeof setTimeout> | null = null

function clearInfoTimer(): void {
  if (infoTimer !== null) {
    clearTimeout(infoTimer)
    infoTimer = null
  }
}

function openInfo(): void {
  clearInfoTimer()
  infoOpen.value = true
}

function closeInfo(focusButton = false): void {
  clearInfoTimer()
  infoOpen.value = false
  infoPinned.value = false
  if (focusButton) infoBtnRef.value?.focus()
}

function scheduleInfoClose(): void {
  if (infoPinned.value) return
  clearInfoTimer()
  infoTimer = setTimeout(() => {
    infoTimer = null
    infoOpen.value = false
  }, 150)
}

function toggleInfo(): void {
  if (infoPinned.value) {
    closeInfo()
    return
  }
  clearInfoTimer()
  infoOpen.value = true
  infoPinned.value = true
}

onClickOutside(infoWrapRef, () => {
  if (infoOpen.value) closeInfo()
})

onBeforeUnmount(clearInfoTimer)

useEventListener(
  window,
  'keydown',
  (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    // 捕获阶段先处理弹窗 / 全屏退出：既避免 Esc 被镜像键盘当成设备返回键，
    // 也保证全屏里打开设备信息/显示菜单时先关闭弹窗。
    if (infoOpen.value) {
      event.preventDefault()
      event.stopPropagation()
      closeInfo(true)
      return
    }
    if (displayOpen.value) {
      event.preventDefault()
      event.stopPropagation()
      displayOpen.value = false
      displayBtnRef.value?.focus()
      return
    }
    if (props.fullscreen) {
      event.preventDefault()
      event.stopPropagation()
      emit('toggle-fullscreen')
    }
  },
  { capture: true },
)

// ---- 当前设备信息（弹窗打开时才查询，兜底用设备列表里的 selectedDevice）
const infoQuery = useDeviceInfo(
  computed(() => props.serial),
  { enabled: infoOpen },
)
const mirrorQuery = useMirrorStatus(computed(() => props.serial), infoOpen)
const info = computed<Device | null>(() => infoQuery.data.value ?? props.selectedDevice)
const infoState = computed(() => {
  const device = info.value
  if (!device || device.state !== 'device') return { label: '离线', tone: 'gray' as const }
  if (device.busy) return { label: '占用中', tone: 'amber' as const }
  return { label: '正常', tone: 'green' as const }
})
const systemText = computed(() => {
  const device = info.value
  if (!device?.android_version) return '—'
  return `Android ${device.android_version}${device.sdk ? ` · SDK ${device.sdk}` : ''}`
})
const resolutionText = computed(() => {
  const device = info.value
  if (!device?.screen_width || !device?.screen_height) return '—'
  return `${device.screen_width} × ${device.screen_height}`
})
const mirrorText = computed(() => {
  const data = mirrorQuery.data.value
  if (!data) return mirrorQuery.isError.value ? '状态不可用' : '查询中…'
  if (!data.active) return '未镜像'
  return `镜像中 ${data.width ?? '?'}×${data.height ?? '?'}`
})
const infoError = computed(() => infoQuery.isError.value)

function refreshInfo(): void {
  void infoQuery.refetch()
  void mirrorQuery.refetch()
}

const DISPLAY_ROWS: ReadonlyArray<{ name: DisplayPrefName; label: string }> = [
  { name: 'touchPosition', label: '显示触控坐标' },
  { name: 'touchRipple', label: '显示点击位置' },
  { name: 'swipeEffect', label: '显示滑动轨迹' },
  { name: 'touchEffect', label: '显示长按脉冲' },
]

const deviceName = computed(() => {
  const device = props.selectedDevice
  if (!device) return '未选择设备'
  return [device.brand, device.model].filter(Boolean).join(' ') || device.serial
})

const deviceDot = computed(() => {
  const device = props.selectedDevice
  if (!device || device.state !== 'device') return 'offline'
  if (device.busy) return 'busy'
  return 'online'
})

const mirrorStateText = computed(() => {
  if (props.streaming) return '实时镜像'
  if (props.starting) return '启动中'
  return props.idle ? '未启动' : '连接中'
})

function toggleDisplay(): void {
  displayOpen.value = !displayOpen.value
}

function updatePref(name: DisplayPrefName, value: boolean): void {
  emit('update-pref', name, value)
}

function previewEffects(): void {
  emit('preview-effects')
}

function openSettings(): void {
  displayOpen.value = false
  emit('open-settings')
}
</script>

<template>
  <header class="mirror-head">
    <div class="mh-device">
      <span class="dot" :class="deviceDot" aria-hidden="true" />
      <span class="mh-name">{{ deviceName }}</span>
      <div
        ref="infoWrapRef"
        class="info-wrap"
        @mouseenter="openInfo"
        @mouseleave="scheduleInfoClose"
      >
        <button
          ref="infoBtnRef"
          type="button"
          class="mh-info-btn"
          title="设备信息"
          aria-label="查看设备信息"
          aria-haspopup="dialog"
          :aria-expanded="infoOpen"
          @click="toggleInfo"
        >
          <el-icon :size="12"><QuestionFilled /></el-icon>
        </button>

        <div
          v-if="infoOpen"
          class="device-info-pop"
          role="dialog"
          aria-label="设备信息"
          @mouseenter="openInfo"
        >
          <div class="dip-head">
            <span class="dip-title">设备信息</span>
            <StatusTag :tone="infoState.tone">{{ infoState.label }}</StatusTag>
            <span class="spacer" />
            <button
              type="button"
              class="dip-refresh"
              title="刷新设备信息"
              aria-label="刷新设备信息"
              @click="refreshInfo"
            >
              <SignalIcon name="refresh" :size="12" label="刷新设备信息" />
            </button>
          </div>
          <div class="console-infocard dip-card">
            <div class="ir"><span>系统</span><strong>{{ systemText }}</strong></div>
            <div class="ir"><span>分辨率</span><strong>{{ resolutionText }}</strong></div>
            <div class="ir"><span>镜像</span><strong>{{ mirrorText }}</strong></div>
            <div class="ir"><span>序列号</span><strong :title="serial">{{ serial }}</strong></div>
          </div>
          <p v-if="infoError" class="dip-error">刷新失败，当前展示的是设备列表里的最近数据。</p>
        </div>
      </div>
      <span class="mh-serial mono">{{ serial }}</span>
      <span class="mh-tag" :class="{ 'is-live': streaming }">{{ mirrorStateText }}</span>
    </div>

    <span class="spacer" />

    <button
      type="button"
      class="mh-btn dev-drawer-btn"
      title="选择设备"
      @click="emit('open-device-drawer')"
    >
      <SignalIcon name="phone" :size="13" />
      设备
    </button>

    <div ref="displayWrapRef" class="display-wrap">
      <button
        ref="displayBtnRef"
        type="button"
        class="mh-btn"
        :aria-expanded="displayOpen"
        aria-haspopup="dialog"
        @click="toggleDisplay"
      >
        <SignalIcon name="eye" :size="13" />
        显示
      </button>

      <div v-if="displayOpen" class="display-pop" role="dialog" aria-label="镜像显示">
        <div class="dp-head">镜像显示</div>

        <div v-for="row in DISPLAY_ROWS" :key="row.name" class="dp-row">
          <span>{{ row.label }}</span>
          <el-switch
            :model-value="displayPrefs[row.name]"
            size="small"
            @update:model-value="updatePref(row.name, $event)"
          />
        </div>

        <p class="dp-hint">完整设置见「设置 → 镜像与性能 → 触控与同步」。</p>

        <button type="button" class="dp-btn" @click="previewEffects">
          <SignalIcon name="play" :size="12" />
          预览特效
        </button>
        <button type="button" class="dp-btn" @click="openSettings">更多显示设置</button>

        <div class="dp-sep" />
        <div class="dp-row">
          <span>脚本触控回显</span>
          <el-switch
            :model-value="scriptEffect"
            size="small"
            @update:model-value="emit('update-script-effect', $event)"
          />
        </div>
      </div>
    </div>

    <button
      type="button"
      class="mh-btn"
      :class="{ 'is-active': fullscreen }"
      :title="fullscreen ? '退出全屏展示（Esc）' : '全屏展示镜像'"
      :aria-pressed="fullscreen"
      @click="emit('toggle-fullscreen')"
    >
      <el-icon :size="13">
        <ScaleToOriginal v-if="fullscreen" />
        <FullScreen v-else />
      </el-icon>
      {{ fullscreen ? '退出全屏' : '全屏' }}
    </button>

    <button
      type="button"
      class="mh-btn"
      title="重新连接镜像并刷新设备状态"
      @click="emit('refresh-mirror')"
    >
      <SignalIcon name="refresh" :size="13" />
      重连
    </button>

    <button
      type="button"
      class="mh-btn danger"
      :disabled="idle || starting"
      title="只断开镜像，不停止脚本运行"
      @click="emit('stop-mirror')"
    >
      <SignalIcon name="x" :size="13" />
      断开
    </button>
  </header>
</template>

<style scoped>
.mirror-head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
  height: 42px;
  padding: 0 12px;
  border-bottom: 1px solid var(--line);
}

.mh-device {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.mh-device .dot {
  flex: none;
}

.mh-name {
  overflow: hidden;
  color: var(--ink);
  font-size: 12.5px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.info-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex: none;
}

.mh-info-btn {
  display: inline-grid;
  place-items: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--muted-2);
  cursor: pointer;
  transition:
    color var(--d1) var(--ease-out),
    background var(--d1) var(--ease-out);
}

.mh-info-btn:hover,
.mh-info-btn[aria-expanded='true'] {
  background: var(--accent-soft);
  color: var(--accent);
}

.device-info-pop {
  position: absolute;
  top: 24px;
  left: -4px;
  z-index: 80;
  width: 256px;
  padding: 10px;
  border: 1px solid var(--line-strong);
  border-radius: 9px;
  background: var(--panel);
  box-shadow: var(--shadow-2);
}

.dip-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 7px;
}

.dip-title {
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 9.5px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.dip-refresh {
  display: inline-grid;
  place-items: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}

.dip-refresh:hover {
  background: var(--panel-2);
  color: var(--ink);
}

.dip-card {
  border-radius: 7px;
}

.dip-error {
  margin: 7px 0 0;
  color: var(--amber);
  font-size: 10px;
  line-height: 1.5;
}

.mh-serial {
  flex: none;
  color: var(--muted-2);
  font-size: 10px;
  white-space: nowrap;
}

.mh-tag {
  flex: none;
  padding: 0 6px;
  border: 1px solid var(--line);
  border-radius: 4px;
  background: var(--panel-3);
  color: var(--muted);
  font-size: 10px;
  line-height: 17px;
  white-space: nowrap;
}

.mh-tag.is-live {
  border-color: var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent);
}

.spacer {
  flex: 1;
}

.mh-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
  height: 26px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--muted);
  font-size: 11.5px;
  white-space: nowrap;
  cursor: pointer;
  transition:
    color var(--d1) var(--ease-out),
    background var(--d1) var(--ease-out),
    border-color var(--d1) var(--ease-out);
}

.mh-btn:hover:not(:disabled) {
  border-color: var(--line);
  background: var(--panel-2);
  color: var(--ink);
}

.mh-btn.is-active {
  border-color: var(--accent-line);
  background: var(--accent-soft);
  color: var(--accent);
}

.mh-btn .el-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.mh-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.mh-btn.danger:hover:not(:disabled) {
  border-color: var(--fail);
  background: var(--fail-soft);
  color: var(--fail);
}

.dev-drawer-btn {
  display: none;
}

.display-wrap {
  position: relative;
  flex: none;
}

.display-pop {
  position: absolute;
  top: 34px;
  right: 0;
  z-index: 70;
  width: 252px;
  padding: 10px;
  border: 1px solid var(--line-strong);
  border-radius: 9px;
  background: var(--panel);
  box-shadow: var(--shadow-2);
}

.dp-head {
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 9.5px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.dp-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 0;
  border-top: 1px solid var(--line-soft);
  color: var(--ink-2);
  font-size: 11px;
}

.dp-head + .dp-row {
  margin-top: 5px;
}

.dp-hint {
  margin: 6px 0 7px;
  color: var(--muted-2);
  font-size: 9.5px;
  line-height: 1.5;
}

.dp-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  width: 100%;
  height: 27px;
  margin-top: 5px;
  padding: 0 8px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: transparent;
  color: var(--muted);
  font-size: 11px;
  cursor: pointer;
}

.dp-btn:hover:not(:disabled) {
  border-color: var(--line-strong);
  background: var(--panel-2);
  color: var(--ink);
}

.dp-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.dp-sep {
  height: 1px;
  margin: 8px 0 2px;
  background: var(--line-soft);
}

@media (max-width: 1080px) {
  .dev-drawer-btn {
    display: inline-flex;
  }

  .mh-serial {
    max-width: 120px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
}

@media (max-width: 640px) {
  .mirror-head {
    padding: 0 8px;
    gap: 3px;
  }

  .mh-tag,
  .mh-serial {
    display: none;
  }

  .mh-btn {
    padding: 0 6px;
  }
}
</style>