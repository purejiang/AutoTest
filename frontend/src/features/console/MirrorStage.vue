<script setup lang="ts">
import { ElMessage } from 'element-plus'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { useDeviceHierarchy, useDevices, useDeviceKey } from '@/api/devices'
import { useSettings } from '@/api/settings'
import SignalIcon from '@/components/SignalIcon.vue'
import { usePersistentFlag } from '@/composables/usePersistentFlag'
import type { Device } from '@/types/api'
import DeviceHierarchyPanel from '@/features/devices/DeviceHierarchyPanel.vue'
import HierarchyNodeTooltip from '@/features/devices/HierarchyNodeTooltip.vue'
import HierarchyOverlay, { type HierarchyOverlayBox } from '@/features/devices/HierarchyOverlay.vue'
import {
  buildInspectorTree,
  labelOf,
  nodesWithinDepth,
  shortClass,
  tipRows,
} from '@/features/devices/lib/hierarchy'

import { useKeyboardInput } from '../mirror/composables/useKeyboardInput'
import { useMirrorSession } from '../mirror/composables/useMirrorSession'
import { usePointerGestures } from '../mirror/composables/usePointerGestures'
import { useRunHintPlacement } from '../mirror/composables/useRunHintPlacement'
import { describeConfigMismatch } from '../mirror/lib/configMismatch'
import {
  DISPLAY_PREF_DEFAULTS,
  DISPLAY_PREF_KEYS,
  SCRIPT_EFFECT_DEFAULT,
  SCRIPT_EFFECT_PREF_KEY,
  type DisplayPrefName,
} from '../mirror/lib/displayPrefs'
import { boundsToBox, cropViewBox, geometryFromHello, normalizedToDevice } from '../mirror/lib/geometry'
import { formatLatencyMs } from '../mirror/lib/metrics'
import { useLiveMarkersStore } from '@/stores/liveMarkers'
import type { MirrorUiStatus } from '../mirror/types'
import MirrorStatusLine from '../mirror/components/MirrorStatusLine.vue'
import MirrorStatusOverlay from '../mirror/components/MirrorStatusOverlay.vue'
import LiveMarkersOverlay from '../mirror/components/LiveMarkersOverlay.vue'
import MirrorRunHint from '../mirror/components/MirrorRunHint.vue'
import TouchEffectOverlay from '../mirror/components/TouchEffectOverlay.vue'
import UnsupportedNotice from '../mirror/components/UnsupportedNotice.vue'
import '../mirror/mirror.css'
import MirrorActionRail from './MirrorActionRail.vue'
import MirrorDeviceHeader from './MirrorDeviceHeader.vue'

interface TouchEffectHandle {
  down: (clientX: number, clientY: number) => void
  move: (clientX: number, clientY: number) => void
  up: (clientX: number, clientY: number) => void
  cancel: () => void
  clear: () => void
  playScriptGesture: (event: import('../mirror/types').MirrorPointerEvent) => void
  getCanvas: () => HTMLCanvasElement | null
}

const props = withDefaults(
  defineProps<{
    serial: string
    token?: string
    selectedDevice: Device | null
    /** 脚本运行中（未暂停）：镜像锁定，手动注入全部禁用（后端同样 409）。 */
    runLocked?: boolean
    /** 脚本已暂停：干预模式开启，手动操作允许并留痕。 */
    runPaused?: boolean
    /** 运行中且未暂停（含启动中）：隐藏动作条，避免误触设备按键。 */
    runBusy?: boolean
  }>(),
  { token: undefined, runLocked: false, runPaused: false, runBusy: false },
)

const emit = defineEmits<{
  'refresh-devices': []
  status: [status: MirrorUiStatus]
  screenshot: []
  'open-settings': []
  'open-device-drawer': []
}>()

const rootRef = ref<HTMLDivElement | null>(null)
const stageRef = ref<HTMLDivElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)
const touchEffectRef = ref<TouchEffectHandle | null>(null)
let previewTimers: number[] = []

const touchPositionEnabled = usePersistentFlag(
  DISPLAY_PREF_KEYS.touchPosition,
  DISPLAY_PREF_DEFAULTS.touchPosition,
)
// 点击位置（圆圈）沿用旧「点击波纹」key；长按脉冲沿用旧「长按脉冲」key。
const longPressEnabled = usePersistentFlag(DISPLAY_PREF_KEYS.touchEffect, DISPLAY_PREF_DEFAULTS.touchEffect)
const swipeEffectEnabled = usePersistentFlag(DISPLAY_PREF_KEYS.swipeEffect, DISPLAY_PREF_DEFAULTS.swipeEffect)
const clickPositionEnabled = usePersistentFlag(DISPLAY_PREF_KEYS.touchRipple, DISPLAY_PREF_DEFAULTS.touchRipple)
const scriptEffectEnabled = usePersistentFlag(SCRIPT_EFFECT_PREF_KEY, SCRIPT_EFFECT_DEFAULT)
const actionError = ref<string | null>(null)
let errorTimer: ReturnType<typeof setTimeout> | null = null

const session = useMirrorSession({
  serial: computed(() => props.serial),
  token: computed(() => props.token),
  canvasRef,
  onPointer: (event) => {
    if (!scriptEffectEnabled.value) return
    touchEffectRef.value?.playScriptGesture(event)
  },
})
const keyMutation = useDeviceKey(props.serial)
const devicesQuery = useDevices({ refetchInterval: 5000 })

// ---------------------------------------------------------------- 层级叠加（实时树）
const hierarchyOpen = ref(false)
// 默认显示全部深度；用户手动调过之后才保留选择。
const hierarchyDepth = ref(Number.POSITIVE_INFINITY)
const depthTouched = ref(false)
const onlyClickable = ref(false)
const selectedHierarchyKey = ref<string | null>(null)
const hoveredHierarchyKey = ref<string | null>(null)
const pointerReadout = ref<{ x: number; y: number } | null>(null)
/** 画框层最近一次指针屏幕坐标：悬停信息卡据此定位（离开画框时清空）。 */
const overlayPointer = ref<{ clientX: number; clientY: number } | null>(null)

const liveMarkers = useLiveMarkersStore()
const liveMarkerItems = computed(() => liveMarkers.markersFor(props.serial))

const liveHierarchy = useDeviceHierarchy(computed(() => props.serial), {
  raw: true,
  enabled: computed(() => hierarchyOpen.value),
  suppressError: true,
})

const liveTree = computed(() => buildInspectorTree(liveHierarchy.data.value?.node))
const hierarchyTree = computed(() => liveTree.value)
const hierarchyGeometry = computed(() => geometryFromHello(session.hello.value))
const hierarchyViewBox = computed(() =>
  hierarchyGeometry.value ? cropViewBox(hierarchyGeometry.value) : '0 0 1 1',
)

function updatePointerReadout(event: { clientX: number; clientY: number }): void {
  const canvas = canvasRef.value
  const geometry = hierarchyGeometry.value
  if (!canvas || !geometry) return
  const rect = canvas.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return
  const nx = (event.clientX - rect.left) / rect.width
  const ny = (event.clientY - rect.top) / rect.height
  if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return
  pointerReadout.value = normalizedToDevice(nx, ny, geometry)
}

function onOverlayPointer(payload: { clientX: number; clientY: number; type: 'move' | 'click' }): void {
  updatePointerReadout(payload)
  overlayPointer.value = { clientX: payload.clientX, clientY: payload.clientY }
}

/** 画框悬停 / 离开：离开时同时清掉信息卡的指针坐标，避免从层级面板悬停时用到过期位置。 */
function onOverlayHover(key: string | null): void {
  hoveredHierarchyKey.value = key
  if (!key) overlayPointer.value = null
}

function onCanvasPointer(event: PointerEvent): void {
  if (hierarchyOpen.value || touchPositionEnabled.value) updatePointerReadout(event)
}
const overlayBoxes = computed<HierarchyOverlayBox[]>(() => {
  if (!hierarchyOpen.value || !hierarchyGeometry.value) return []
  return nodesWithinDepth(hierarchyTree.value, hierarchyDepth.value)
    .filter((item) => item.node.visible !== false)
    .filter((item) => !onlyClickable.value || item.node.clickable)
    .slice(0, 3000)
    .flatMap((item) => {
      const box = boundsToBox(item.node.bounds)
      if (!box) return []
      return [
        {
          key: item.key,
          label: labelOf(item.node, 48),
          x: box.x,
          y: box.y,
          width: box.width,
          height: box.height,
          depth: item.depth,
          clickable: item.node.clickable,
          visible: item.node.visible,
        },
      ]
    })
})
/** 悬停信息卡：只在画框悬停到节点时显示（层级面板悬停不弹卡，避免位置和指针错位）。 */
const hierarchyTipNode = computed(() => {
  if (!hierarchyOpen.value || !hoveredHierarchyKey.value) return null
  return hierarchyTree.value.flat.find((item) => item.key === hoveredHierarchyKey.value) ?? null
})
const hierarchyTipRows = computed(() =>
  hierarchyTipNode.value ? tipRows(hierarchyTipNode.value.node, hierarchyTipNode.value.order) : [],
)
const hierarchyTipTitle = computed(() =>
  hierarchyTipNode.value ? shortClass(hierarchyTipNode.value.node.class_name) : '',
)
const hierarchyLoading = computed(() => liveHierarchy.isFetching.value)
const hierarchyError = computed(() => {
  const error = liveHierarchy.error.value
  if (!error) return null
  return error instanceof Error ? error.message : String(error)
})
const hierarchyRaw = computed(() => liveHierarchy.data.value?.raw ?? null)
const hierarchyElapsed = computed(() => liveHierarchy.data.value?.elapsedMs ?? null)

function openHierarchy(): void {
  hierarchyOpen.value = true
}

function closeHierarchy(): void {
  hierarchyOpen.value = false
  selectedHierarchyKey.value = null
  hoveredHierarchyKey.value = null
  overlayPointer.value = null
  clearPointerReadout()
}

function onHierarchyDrawerClosed(): void {
  selectedHierarchyKey.value = null
  hoveredHierarchyKey.value = null
  overlayPointer.value = null
  clearPointerReadout()
}

function refreshHierarchy(): void {
  void liveHierarchy.refetch()
}

function selectHierarchy(key: string): void {
  selectedHierarchyKey.value = key
}

function setHierarchyDepth(value: number): void {
  depthTouched.value = true
  hierarchyDepth.value = Math.max(0, Math.min(hierarchyTree.value.maxDepth, Math.round(value)))
}

watch(
  () => props.serial,
  () => {
    clearPreviewTimers()
    depthTouched.value = false
    hierarchyDepth.value = Number.POSITIVE_INFINITY
    closeHierarchy()
  },
)

watch(hierarchyTree, (tree) => {
  if (selectedHierarchyKey.value && !tree.flat.some((item) => item.key === selectedHierarchyKey.value)) {
    selectedHierarchyKey.value = null
  }
  if (!depthTouched.value) hierarchyDepth.value = tree.maxDepth
  else if (hierarchyDepth.value > tree.maxDepth) hierarchyDepth.value = tree.maxDepth
})

watch(
  () => session.status.value,
  (status) => emit('status', status),
  { immediate: true },
)

// 设置变更后当前镜像仍在旧参数上跑：提示并允许一键重启。
// 注意 hello.max_size 是**算过缩放后的实际长边**，不是设置页的上限——比较逻辑见
// ../mirror/lib/configMismatch.ts（历史上这里直接拿两者比较，导致常驻一条假提示）。
const settingsQuery = useSettings()
const restartingMirror = ref(false)
const configMismatch = computed(() =>
  describeConfigMismatch(session.hello.value, settingsQuery.data.value?.effective),
)
// 用户点“忽略”后不再打扰；设置又变了（summary 变化）或换了设备时重新提示。
const dismissedMismatch = ref<string | null>(null)
const visibleMismatch = computed(() =>
  configMismatch.value && configMismatch.value.summary !== dismissedMismatch.value
    ? configMismatch.value
    : null,
)
watch(
  () => props.serial,
  () => {
    dismissedMismatch.value = null
  },
)

function dismissMismatch(): void {
  dismissedMismatch.value = configMismatch.value?.summary ?? null
}

const mismatchText = computed(() => {
  const mismatch = visibleMismatch.value
  if (!mismatch) return ''
  const running = mismatch.runningLongEdge > 0 ? `（长边 ${mismatch.runningLongEdge}px）` : ''
  return `画质设置已变更（${mismatch.summary}），当前镜像仍按旧参数运行${running}，重启镜像后生效。`
})

async function restartMirrorForConfig(): Promise<void> {
  if (restartingMirror.value) return
  restartingMirror.value = true
  try {
    await session.stopMirror()
    await session.startMirror()
  } finally {
    restartingMirror.value = false
  }
}

const gestures = usePointerGestures({
  serial: computed(() => props.serial),
  canvasRef,
  enabled: computed(() => session.status.value === 'streaming' && !props.runLocked),
  onError: (message) => {
    actionError.value = message
  },
  wsTouch: session.sendTouch,
})

const keyboard = useKeyboardInput({
  serial: computed(() => props.serial),
  enabled: computed(
    () => session.status.value === 'streaming' && session.isSupported && !props.runLocked,
  ),
  onError: (message) => {
    actionError.value = message
  },
})

// 脚本开始运行 -> 立即锁定：把可能悬着的手势补 UP、清掉触点特效、收起菜单。
watch(
  () => props.runLocked,
  (locked) => {
    if (!locked) return
    gestures.abortGesture()
    touchEffectRef.value?.clear()
  },
)

// 锁定/暂停提示：放大并让位到画面四周留白，放不下时移到舞台外整行横幅。
const runHintActive = computed(() => props.runLocked || props.runPaused)
const runHintMode = computed<'locked' | 'paused'>(() => (props.runLocked ? 'locked' : 'paused'))
const runHintPlacement = useRunHintPlacement({ active: runHintActive, stageRef, canvasRef })

watch(actionError, (value) => {
  if (errorTimer !== null) clearTimeout(errorTimer)
  if (!value) return
  errorTimer = setTimeout(() => {
    actionError.value = null
    errorTimer = null
  }, 5000)
})

watch(
  () => session.status.value,
  (status) => {
    if (status !== 'streaming') touchEffectRef.value?.clear()
  },
)

onMounted(() => {
  // 首次挂载时把状态同步给父组件（watch immediate 可能早于父组件监听）。
  emit('status', session.status.value)
  // 捕获阶段兜底：即使画布的指针捕获被丢掉、或松手点落在黑色区域（不是画布）上，
  // 也能收到 pointerup/pointercancel 并补发 UP。
  window.addEventListener('pointerup', handleWindowPointerEnd, true)
  window.addEventListener('pointercancel', handleWindowPointerEnd, true)
  window.addEventListener('blur', handleWindowBlur)
  document.addEventListener('visibilitychange', handleVisibilityChange)
})

onBeforeUnmount(() => {
  clearPreviewTimers()
  if (errorTimer !== null) clearTimeout(errorTimer)
  canvasRef.value?.removeEventListener('pointerrawupdate', handlePointerRawUpdate)
  window.removeEventListener('pointerup', handleWindowPointerEnd, true)
  window.removeEventListener('pointercancel', handleWindowPointerEnd, true)
  window.removeEventListener('blur', handleWindowBlur)
  document.removeEventListener('visibilitychange', handleVisibilityChange)
  releaseOnFocusLoss()
})

const status = computed(() => session.status.value)
const streaming = computed(() => status.value === 'streaming')
const idle = computed(() => status.value === 'idle')
const starting = computed(() => status.value === 'starting' || status.value === 'checking')
const deviceName = computed(() => {
  const device = props.selectedDevice
  if (!device) return '未选择设备'
  return [device.brand, device.model].filter(Boolean).join(' ') || device.serial
})
const deviceStateText = computed(() => {
  const device = props.selectedDevice
  if (!device) return '离线'
  if (device.state !== 'device') return device.state === 'unauthorized' ? '未授权' : '离线'
  if (device.busy) return device.busy_reason || '占用中'
  return '在线'
})
const fps = computed(() => session.stats.value.fps ?? 0)
// 两个帧率的关系：这里是“画布实际画了多少帧”，状态行的“设备出帧”是“后端从设备读到多少帧”。
const fpsHint = computed(() => {
  const serverFps = session.stats.value.serverFps
  const head = '画布实际渲染帧率（浏览器解码 + 绘制，受屏幕刷新率与解码能力限制）。'
  const tail = '画面静止时设备不出新帧，两个数字都会变低，属正常。'
  return serverFps === undefined ? `${head}${tail}` : `${head}设备出帧 ${serverFps}fps。${tail}`
})
const hudVisible = computed(() => streaming.value)
// 绘制耗时保留给诊断/tooltip；HUD 中间值是“收到视频帧 → 画布呈现”的延迟。
const drawMs = computed(() => session.stats.value.drawMs ?? 0)
const latencyText = computed(() => formatLatencyMs(session.stats.value.latencyMs))
const hudHint = computed(() => {
  const draw = drawMs.value > 0 ? `单帧绘制 ${drawMs.value.toFixed(1)} ms。` : ''
  return `渲染延迟：从收到视频帧到画布呈现（含解码排队与绘制）。${draw}${fpsHint.value}`
})
const droppedFrames = computed(() => session.stats.value.dropped ?? 0)
const displayResolution = computed(() => {
  const hello = session.hello.value
  if (!hello || !hello.width || !hello.height) return '— × —'
  return `${hello.width} × ${hello.height}`
})
// 横竖屏：rotation 优先（90/270 即横屏），其次看 hello / 设备自然分辨率。
const landscape = computed(() => {
  const device = props.selectedDevice
  if (device && device.rotation % 180 !== 0) return true
  const hello = session.hello.value
  if (hello?.width && hello?.height) return hello.width > hello.height
  return Boolean(device && device.screen_width > device.screen_height)
})

function clearPointerReadout(): void {
  pointerReadout.value = null
}

// 关闭「触控位置」时清掉上一次坐标，避免残留显示或与层级树光标混淆。
watch(touchPositionEnabled, (enabled) => {
  if (!enabled) clearPointerReadout()
})

const displayPrefs = computed<Record<DisplayPrefName, boolean>>(() => ({
  touchPosition: touchPositionEnabled.value,
  touchRipple: clickPositionEnabled.value,
  swipeEffect: swipeEffectEnabled.value,
  touchEffect: longPressEnabled.value,
}))

function setDisplayPref(name: DisplayPrefName, value: boolean): void {
  if (name === 'touchPosition') touchPositionEnabled.value = value
  else if (name === 'touchRipple') clickPositionEnabled.value = value
  else if (name === 'swipeEffect') swipeEffectEnabled.value = value
  else if (name === 'touchEffect') longPressEnabled.value = value
}

function focusPanel(): void {
  rootRef.value?.focus({ preventScroll: true })
}

function getOverlayCanvas(): HTMLCanvasElement | null {
  return touchEffectRef.value?.getCanvas() ?? null
}

function getCanvas(): HTMLCanvasElement | null {
  return canvasRef.value
}

function handlePointerDown(event: PointerEvent): void {
  onCanvasPointer(event)
  if (props.runLocked) return
  focusPanel()
  touchEffectRef.value?.down(event.clientX, event.clientY)
  gestures.handlers.onPointerDown(event)
}

function handlePointerMove(event: PointerEvent): void {
  onCanvasPointer(event)
  if (props.runLocked) return
  // 鼠标/笔在“没按键”的情况下还在移动 = 上一次 pointerup 丢了（在手机区域外松手、
  // 浏览器丢掉了指针捕获、或在窗口外松开）：先用当前位置补一条 UP 收尾，
  // 否则设备端会一直保持按压、触点特效也停不下来。
  if (gestures.isDragging(event.pointerId) && event.pointerType !== 'touch' && event.buttons === 0) {
    handlePointerUp(event)
    return
  }
  touchEffectRef.value?.move(event.clientX, event.clientY)
  gestures.handlers.onPointerMove(event)
}

function handlePointerUp(event: PointerEvent): void {
  onCanvasPointer(event)
  if (props.runLocked) return
  touchEffectRef.value?.up(event.clientX, event.clientY)
  gestures.handlers.onPointerUp(event)
}

function handlePointerCancel(event: PointerEvent): void {
  if (props.runLocked) return
  touchEffectRef.value?.cancel()
  gestures.handlers.onPointerCancel(event)
}

// pointerrawupdate（Chrome）不在 Vue 模板的事件类型里，手动绑定：拖动样本不对齐 rAF、即时下发。
// 没有 rawupdate 的浏览器不会触发，手势仍走 pointermove。用 passive：这里不做 preventDefault。
function handlePointerRawUpdate(event: Event): void {
  const pointerEvent = event as PointerEvent
  // 与 handlePointerMove 同一条兜底：按键已经抬起却还在移动 → 上一次 UP 丢了。
  if (
    gestures.isDragging(pointerEvent.pointerId) &&
    pointerEvent.pointerType !== 'touch' &&
    pointerEvent.buttons === 0
  ) {
    handlePointerUp(pointerEvent)
    return
  }
  gestures.handlers.onPointerRawUpdate(pointerEvent)
}

// 指针捕获被浏览器丢掉时，pointerup 会落到别的元素（黑色区域）上、画布收不到：
// 在 window 上再兜一层，保证每段手势都有 UP 收尾，设备端不会悬空按压。
function handleWindowPointerEnd(event: PointerEvent): void {
  if (event.type === 'pointercancel') handlePointerCancel(event)
  else handlePointerUp(event)
}

// 拖动中窗口失焦 / 页面切到后台（切应用、系统弹窗、Cmd-Tab）时浏览器可能再也不发 pointerup：
// 用最后位置补 UP，避免设备端停在按下状态。
function releaseOnFocusLoss(): void {
  if (!gestures.isDragging()) return
  touchEffectRef.value?.cancel()
  gestures.abortGesture()
}

function handleWindowBlur(): void {
  releaseOnFocusLoss()
}

function handleVisibilityChange(): void {
  if (document.hidden) releaseOnFocusLoss()
}

watch(canvasRef, (canvas, previous) => {
  previous?.removeEventListener('pointerrawupdate', handlePointerRawUpdate)
  canvas?.addEventListener('pointerrawupdate', handlePointerRawUpdate, { passive: true })
})

function handleKeydown(event: KeyboardEvent): void {
  keyboard.onKeyDown(event)
}

function refreshDevices(): void {
  devicesQuery.refetch()
  emit('refresh-devices')
}

function refreshMirror(): void {
  refreshDevices()
  // 「重连」是唯一恢复入口：空闲时启动，其余情况重建流（不再单独请求关键帧）。
  if (idle.value) void session.startMirror()
  else session.reconnect()
}

function sendKeySilent(key: string): void {
  if (props.runLocked) return
  keyMutation.mutate({ key })
}

// 显示菜单「预览特效」：只驱动本地叠加层（不发给设备），按点击/滑动/长按依次演示一遍。
function clearPreviewTimers(): void {
  for (const timer of previewTimers) window.clearTimeout(timer)
  previewTimers = []
}

function previewEffects(): void {
  const canvas = canvasRef.value
  if (!canvas) return
  const rect = canvas.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return
  const at = (nx: number, ny: number) => ({
    x: rect.left + rect.width * nx,
    y: rect.top + rect.height * ny,
  })
  clearPreviewTimers()
  const tap = at(0.32, 0.58)
  touchEffectRef.value?.down(tap.x, tap.y)
  previewTimers.push(window.setTimeout(() => touchEffectRef.value?.up(tap.x, tap.y), 260))

  const swipeFrom = at(0.22, 0.66)
  const swipeTo = at(0.8, 0.66)
  previewTimers.push(
    window.setTimeout(() => {
      touchEffectRef.value?.down(swipeFrom.x, swipeFrom.y)
      const steps = 8
      for (let index = 1; index <= steps; index += 1) {
        const ratio = index / steps
        previewTimers.push(
          window.setTimeout(
            () =>
              touchEffectRef.value?.move(
                swipeFrom.x + (swipeTo.x - swipeFrom.x) * ratio,
                swipeFrom.y,
              ),
            index * 45,
          ),
        )
      }
      previewTimers.push(
        window.setTimeout(() => touchEffectRef.value?.up(swipeTo.x, swipeTo.y), steps * 45 + 40),
      )
    }, 460),
  )

  const hold = at(0.62, 0.74)
  previewTimers.push(
    window.setTimeout(() => {
      touchEffectRef.value?.down(hold.x, hold.y)
      previewTimers.push(window.setTimeout(() => touchEffectRef.value?.up(hold.x, hold.y), 900))
    }, 1000),
  )
}

defineExpose({
  openHierarchy,
  closeHierarchy,
  hierarchyActive: hierarchyOpen,
  getCanvas,
  getOverlayCanvas,
  startMirror: () => session.startMirror(),
  stopMirror: () => session.stopMirror(),
  reconnect: () => session.reconnect(),
  status: session.status,
  stats: session.stats,
  hello: session.hello,
})
</script>

<template>
  <div ref="rootRef" class="console-mirror" tabindex="0" @keydown="handleKeydown">
    <UnsupportedNotice v-if="!session.isSupported" />
    <template v-else>
      <MirrorDeviceHeader
        :serial="serial"
        :selected-device="selectedDevice"
        :idle="idle"
        :starting="starting"
        :streaming="streaming"
        :display-prefs="displayPrefs"
        :script-effect="scriptEffectEnabled"
        @update-pref="setDisplayPref"
        @update-script-effect="scriptEffectEnabled = $event"
        @preview-effects="previewEffects"
        @open-settings="emit('open-settings')"
        @open-device-drawer="emit('open-device-drawer')"
        @refresh-mirror="refreshMirror"
        @stop-mirror="session.stopMirror()"
      />

      <div v-if="visibleMismatch" class="mirror-config-alert">
        <span>{{ mismatchText }}</span>
        <span class="mirror-config-alert-actions">
          <el-button size="small" type="primary" :loading="restartingMirror" @click="restartMirrorForConfig">
            立即重启镜像
          </el-button>
          <el-button size="small" text @click="dismissMismatch">忽略</el-button>
        </span>
      </div>

      <MirrorRunHint
        v-if="runHintPlacement.kind === 'bar'"
        :mode="runHintMode"
        :placement="runHintPlacement"
      />

      <div
        ref="stageRef"
        :class="['mirror-stage', 'console-stage', { 'is-landscape': landscape }]"
        @click="focusPanel"
      >
        <canvas
          ref="canvasRef"
          class="mirror-canvas"
          :class="{ 'is-locked': runLocked }"
          @pointerdown="handlePointerDown"
          @pointermove="handlePointerMove"
          @pointerup="handlePointerUp"
          @pointercancel="handlePointerCancel"
        />
        <TouchEffectOverlay
          ref="touchEffectRef"
          :enabled="
            streaming &&
            (clickPositionEnabled || longPressEnabled || swipeEffectEnabled || scriptEffectEnabled)
          "
          :tap-enabled="clickPositionEnabled"
          :long-press-enabled="longPressEnabled"
          :swipe-enabled="swipeEffectEnabled"
          :script-enabled="scriptEffectEnabled"
          :target="canvasRef"
        />
        <LiveMarkersOverlay
          v-if="liveMarkerItems.length > 0 && hierarchyGeometry"
          :markers="liveMarkerItems"
          :view-box="hierarchyViewBox"
          :target="canvasRef"
        />
        <HierarchyOverlay
          v-if="hierarchyOpen"
          :boxes="overlayBoxes"
          :view-box="hierarchyViewBox"
          :selected-key="selectedHierarchyKey"
          :hovered-key="hoveredHierarchyKey"
          :target="canvasRef"
          label-mode="selected"
          :depth-colors="true"
          @hover="onOverlayHover"
          @select="selectHierarchy"
          @pointer="onOverlayPointer"
        />
        <HierarchyNodeTooltip
          v-if="hierarchyOpen && hierarchyTipNode && overlayPointer"
          :rows="hierarchyTipRows"
          :title="hierarchyTipTitle"
          :depth="hierarchyTipNode.depth"
          :pointer="overlayPointer"
          :container="stageRef"
          :max-width="360"
        />
        <el-drawer
          v-model="hierarchyOpen"
          :with-header="false"
          size="min(452px, 94vw)"
          append-to-body
          :modal="false"
          :lock-scroll="false"
          class="hierarchy-side-drawer"
          @closed="onHierarchyDrawerClosed"
        >
          <DeviceHierarchyPanel
            :tree="hierarchyTree"
            :selected-key="selectedHierarchyKey"
            :hovered-key="hoveredHierarchyKey"
            :depth="hierarchyDepth"
            :only-clickable="onlyClickable"
            :loading="hierarchyLoading"
            :error="hierarchyError"
            :raw-xml="hierarchyRaw"
            :elapsed-ms="hierarchyElapsed"
            @update:selected-key="selectedHierarchyKey = $event"
            @update:depth="setHierarchyDepth"
            @update:only-clickable="onlyClickable = $event"
            @hover="hoveredHierarchyKey = $event"
            @refresh="refreshHierarchy"
            @close="closeHierarchy"
          />
        </el-drawer>
        <MirrorStatusOverlay
          :status="status"
          :error="session.error.value"
          :hello="session.hello.value"
          :has-frame="session.stats.value.decoded > 0"
          @start="session.startMirror()"
          @retry="session.reconnect()"
        />

        <div v-if="streaming" class="mirror-hud mirror-hud-left" aria-label="分辨率">
          <SignalIcon name="phone" :size="11" />
          <span>{{ displayResolution }}</span>
        </div>
        <div
          v-if="streaming"
          class="mirror-hud mirror-hud-right"
          :title="hudHint"
          :aria-label="`串流指标：${fps} fps，延迟 ${latencyText}，掉帧 ${droppedFrames}`"
        >
          <span class="dot live" />
          <b>{{ fps }} fps</b>
          <span class="hsep" />
          <b>{{ latencyText }}</b>
          <span class="hsep" />
          <span>掉帧 {{ droppedFrames }}</span>
        </div>
        <div v-if="touchPositionEnabled && pointerReadout" class="mirror-touch-readout" aria-live="off">
          {{ pointerReadout.x }}, {{ pointerReadout.y }}
        </div>
        <div v-if="hierarchyOpen && pointerReadout" class="hierarchy-cursor-readout">
          X {{ pointerReadout.x }} · Y {{ pointerReadout.y }}
        </div>
        <MirrorRunHint
          v-if="runHintPlacement.kind === 'pill' || runHintPlacement.kind === 'strip'"
          :mode="runHintMode"
          :placement="runHintPlacement"
        />

        <MirrorActionRail
          v-if="!runBusy"
          :locked="runLocked"
          :landscape="landscape"
          @key="sendKeySilent"
          @screenshot="emit('screenshot')"
        />
        <slot name="stage-overlay" />
      </div>

      <MirrorStatusLine
        v-if="!streaming"
        :session="session"
        :pending-text="keyboard.pendingText.value"
        :busy="gestures.busy.value"
      />
      <div class="inline-error mirror-errorline" role="alert">{{ actionError ?? session.error.value ?? '' }}</div>
    </template>
  </div>
</template>

<style scoped>
/* 控制台镜像台：单行头部 + 满幅深色舞台（HUD / 动作条 / 悬浮传输条都叠在舞台内）。 */
.console-mirror {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  height: 100%;
  outline: none;
}

.console-mirror:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.mirror-config-alert {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex: none;
  flex-wrap: wrap;
  margin: 8px 8px 0;
  padding: 7px 9px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--amber-soft);
  color: var(--amber);
  font-size: 11px;
}

.mirror-config-alert-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}

/* 说明文案允许换行，按钮不被挤走 */
.mirror-config-alert > span:first-child {
  flex: 1;
  min-width: 180px;
}

/* 镜像台始终是深色区域：裸色来自原型（--stage / --stage-grid 也是深色 token）。 */
.console-stage {
  position: relative;
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: auto;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  border: 0;
  border-radius: 0;
  background-color: var(--stage);
  background-image: radial-gradient(var(--stage-grid) 1px, transparent 1px);
  background-size: 20px 20px;
  box-shadow: none;
}

/* 舞台中心很淡的强调色光晕，让纯黑区域有焦点（原型 .stage::before）。 */
.console-stage::before {
  content: '';
  position: absolute;
  width: min(760px, 70%);
  height: min(560px, 70%);
  border-radius: 50%;
  background: radial-gradient(closest-side, var(--accent-soft), transparent 72%);
  filter: blur(10px);
  pointer-events: none;
}

.mirror-canvas {
  position: relative;
  z-index: 1;
  max-width: 100%;
  max-height: 100%;
}

/* 脚本运行中：镜像锁定，鼠标显示禁止。 */
.mirror-canvas.is-locked {
  cursor: not-allowed;
}

/* 横屏：底部留出动作条横排的空间，画面不被动条压住。 */
.console-stage.is-landscape .mirror-canvas {
  max-height: calc(100% - 64px);
}

.hierarchy-cursor-readout {
  position: absolute;
  left: 8px;
  bottom: 8px;
  z-index: 7;
  padding: 3px 7px;
  border: 1px solid rgba(56, 189, 248, 0.35);
  border-radius: 5px;
  background: rgba(10, 14, 20, 0.82);
  color: #7dd3fc;
  font-family: var(--mono);
  font-size: 10px;
  pointer-events: none;
}

.console-mirror :deep(.mirror-statusline) {
  flex: none;
  height: auto;
  min-height: 28px;
  padding: 0 12px;
  border-top: 1px solid var(--line);
  color: var(--muted);
  font-size: 10.5px;
}

.console-mirror :deep(.mirror-errorline) {
  flex: none;
  padding: 0 12px;
  font-size: 10.5px;
}

.console-mirror :deep(.mirror-placeholder-title) {
  font-size: 14px;
}

.console-mirror :deep(.mirror-placeholder-hint) {
  max-width: 330px;
  font-size: 11.5px;
}

@media (max-width: 640px) {
  .console-stage {
    background-size: 16px 16px;
  }
}

/* 层级抽屉由 append-to-body 挂到 body，scoped 选择器够不到内部；这里只做容器级覆盖。 */
:global(.hierarchy-side-drawer) {
  background: var(--panel);
  border-left: 1px solid var(--line-strong);
}

:global(.hierarchy-side-drawer .el-drawer__body) {
  padding: 0;
}
</style>
