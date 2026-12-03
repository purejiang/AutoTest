<script setup lang="ts">
import { VideoPlay } from '@element-plus/icons-vue'
import { onClickOutside } from '@vueuse/core'
import { ElMessage } from 'element-plus'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { useDeviceHierarchy, useDevices, useDeviceKey, useDeviceSnapshot } from '@/api/devices'
import { useSettings } from '@/api/settings'
import { usePersistentFlag } from '@/composables/usePersistentFlag'
import type { Device } from '@/types/api'
import DeviceHierarchyPanel from '@/features/devices/DeviceHierarchyPanel.vue'
import { buildInspectorTree, labelOf, nodesWithinDepth } from '@/features/devices/lib/hierarchy'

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
} from '../mirror/lib/displayPrefs'
import { boundsToBox, cropViewBox, geometryFromHello, normalizedToDevice } from '../mirror/lib/geometry'
import { useLiveMarkersStore } from '@/stores/liveMarkers'
import type { MirrorUiStatus } from '../mirror/types'
import MirrorStatusLine from '../mirror/components/MirrorStatusLine.vue'
import MirrorStatusOverlay from '../mirror/components/MirrorStatusOverlay.vue'
import LiveMarkersOverlay from '../mirror/components/LiveMarkersOverlay.vue'
import MirrorOverlay from '../mirror/components/MirrorOverlay.vue'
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
    devices: Device[]
    selectedDevice: Device | null
    /** 脚本运行中（未暂停）：镜像锁定，手动注入全部禁用（后端同样 409）。 */
    runLocked?: boolean
    /** 脚本已暂停：干预模式开启，手动操作允许并留痕。 */
    runPaused?: boolean
  }>(),
  { token: undefined, runLocked: false, runPaused: false },
)

const emit = defineEmits<{
  'select-device': [serial: string]
  'connect-device': []
  'refresh-devices': []
  'disconnect-device': [device: Device]
  status: [status: MirrorUiStatus]
  screenshot: []
}>()

const rootRef = ref<HTMLDivElement | null>(null)
const stageRef = ref<HTMLDivElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)
const touchEffectRef = ref<TouchEffectHandle | null>(null)
const effectMenuRef = ref<HTMLDivElement | null>(null)
const effectPopoverOpen = ref(false)

const touchPositionEnabled = usePersistentFlag(
  DISPLAY_PREF_KEYS.touchPosition,
  DISPLAY_PREF_DEFAULTS.touchPosition,
)
const tapEffectEnabled = usePersistentFlag(DISPLAY_PREF_KEYS.touchEffect, DISPLAY_PREF_DEFAULTS.touchEffect)
const swipeEffectEnabled = usePersistentFlag(DISPLAY_PREF_KEYS.swipeEffect, DISPLAY_PREF_DEFAULTS.swipeEffect)
const rippleEnabled = usePersistentFlag(DISPLAY_PREF_KEYS.touchRipple, DISPLAY_PREF_DEFAULTS.touchRipple)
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

// ---------------------------------------------------------------- 层级叠加/冻结检查
const hierarchyOpen = ref(false)
const hierarchyDepth = ref(3)
const onlyClickable = ref(false)
const selectedHierarchyKey = ref<string | null>(null)
const hoveredHierarchyKey = ref<string | null>(null)
const frozen = ref(false)
const frozenNonce = ref(0)
const pointerReadout = ref<{ x: number; y: number } | null>(null)

const liveMarkers = useLiveMarkersStore()
const liveMarkerItems = computed(() => liveMarkers.markersFor(props.serial))

const liveHierarchy = useDeviceHierarchy(computed(() => props.serial), {
  raw: true,
  enabled: computed(() => hierarchyOpen.value && !frozen.value),
  suppressError: true,
})
const snapshot = useDeviceSnapshot(computed(() => props.serial), {
  enabled: computed(() => frozen.value),
  raw: true,
  nonce: computed(() => frozenNonce.value),
})

const liveTree = computed(() => buildInspectorTree(liveHierarchy.data.value?.node))
const frozenTree = computed(() => buildInspectorTree(snapshot.hierarchy.value?.node))
const hierarchyTree = computed(() => (frozen.value ? frozenTree.value : liveTree.value))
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
}

function onCanvasPointer(event: PointerEvent): void {
  if (hierarchyOpen.value || touchPositionEnabled.value) updatePointerReadout(event)
}
const overlayBoxes = computed(() => {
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
          x1: box.x,
          y1: box.y,
          x2: box.x + box.width,
          y2: box.y + box.height,
          clickable: item.node.clickable,
          visible: item.node.visible,
          depth: item.depth,
        },
      ]
    })
})
const hierarchyLoading = computed(() =>
  frozen.value ? snapshot.isFetching.value : liveHierarchy.isFetching.value,
)
const hierarchyError = computed(() => {
  const error = frozen.value ? snapshot.error.value : liveHierarchy.error.value
  if (!error) return null
  return error instanceof Error ? error.message : String(error)
})
const hierarchyRaw = computed(() =>
  frozen.value ? snapshot.hierarchy.value?.raw ?? null : liveHierarchy.data.value?.raw ?? null,
)

function openHierarchy(): void {
  hierarchyOpen.value = true
}

function closeHierarchy(): void {
  hierarchyOpen.value = false
  frozen.value = false
  selectedHierarchyKey.value = null
  hoveredHierarchyKey.value = null
  pointerReadout.value = null
}

function onHierarchyDrawerClosed(): void {
  frozen.value = false
  selectedHierarchyKey.value = null
  hoveredHierarchyKey.value = null
  pointerReadout.value = null
}

async function freezeInspect(): Promise<void> {
  hierarchyOpen.value = true
  frozen.value = true
  await nextTick()
  await snapshot.refetch()
}

function unfreeze(): void {
  frozen.value = false
}

function refreshHierarchy(): void {
  if (frozen.value) void snapshot.refetch()
  else void liveHierarchy.refetch()
}

function selectHierarchy(key: string): void {
  selectedHierarchyKey.value = key
}

function setHierarchyDepth(value: number): void {
  hierarchyDepth.value = Math.max(0, Math.min(hierarchyTree.value.maxDepth, Math.round(value)))
}

watch(
  () => props.serial,
  () => closeHierarchy(),
)

watch(hierarchyTree, (tree) => {
  if (selectedHierarchyKey.value && !tree.flat.some((item) => item.key === selectedHierarchyKey.value)) {
    selectedHierarchyKey.value = null
  }
  if (hierarchyDepth.value > tree.maxDepth) hierarchyDepth.value = tree.maxDepth
})

watch(frozen, (value) => {
  if (!value) return
  gestures.abortGesture()
  touchEffectRef.value?.clear()
  effectPopoverOpen.value = false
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
  enabled: computed(() => session.status.value === 'streaming' && !props.runLocked && !frozen.value),
  onError: (message) => {
    actionError.value = message
  },
  wsTouch: session.sendTouch,
})

const keyboard = useKeyboardInput({
  serial: computed(() => props.serial),
  enabled: computed(
    () => session.status.value === 'streaming' && session.isSupported && !props.runLocked && !frozen.value,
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
    effectPopoverOpen.value = false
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

onClickOutside(effectMenuRef, () => {
  effectPopoverOpen.value = false
})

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
const resolutionText = computed(() => {
  const hello = session.hello.value
  if (!hello || !hello.width || !hello.height) return '—'
  return `${hello.width}×${hello.height}`
})
const drawMs = computed(() => Math.round(session.stats.value.drawMs ?? 0))
const droppedFrames = computed(() => session.stats.value.dropped ?? 0)
const effectCount = computed(
  () =>
    (touchPositionEnabled.value ? 1 : 0) +
    (tapEffectEnabled.value ? 1 : 0) +
    (tapEffectEnabled.value && rippleEnabled.value ? 1 : 0) +
    (swipeEffectEnabled.value ? 1 : 0) +
    (scriptEffectEnabled.value ? 1 : 0),
)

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
  if (props.runLocked || frozen.value) return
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
  if (event.key === 'Escape' && effectPopoverOpen.value) {
    event.preventDefault()
    event.stopPropagation()
    effectPopoverOpen.value = false
    return
  }
  keyboard.onKeyDown(event)
}

function refreshDevices(): void {
  devicesQuery.refetch()
  emit('refresh-devices')
}

function toggleMirror(): void {
  if (idle.value) {
    void session.startMirror()
  } else {
    void session.stopMirror()
  }
}

function refreshMirror(): void {
  refreshDevices()
  if (streaming.value) session.requestKeyframe()
  else if (!idle.value) session.reconnect()
}

function sendKeySilent(key: string): void {
  if (props.runLocked || frozen.value) return
  keyMutation.mutate({ key })
}

function toggleAllEffects(value: boolean): void {
  touchPositionEnabled.value = value
  tapEffectEnabled.value = value
  swipeEffectEnabled.value = value
  rippleEnabled.value = value
  scriptEffectEnabled.value = value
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
        :devices="devices"
        :selected-device="selectedDevice"
        :idle="idle"
        :starting="starting"
        @select-device="emit('select-device', $event)"
        @connect-device="emit('connect-device')"
        @refresh-devices="refreshDevices"
        @disconnect-device="emit('disconnect-device', $event)"
        @toggle-mirror="toggleMirror"
        @refresh-mirror="refreshMirror"
      />

      <div class="mirror-toolbar">
        <span class="spacer" />
        <el-button
          v-if="hierarchyOpen"
          size="small"
          text
          :disabled="!streaming && !frozen"
          @click="frozen ? unfreeze() : freezeInspect()"
        >
          {{ frozen ? '继续' : '冻结检查' }}
        </el-button>
        <div ref="effectMenuRef" class="effect-menu-wrap">
          <el-button
            size="small"
            text
            :aria-expanded="effectPopoverOpen"
            @click="effectPopoverOpen = !effectPopoverOpen"
          >
            显示
            <span class="count" :class="{ on: effectCount > 0 }">{{ effectCount }}</span>
          </el-button>
          <div v-if="effectPopoverOpen" class="effect-popover" role="dialog" aria-label="显示设置">
            <div class="effect-head">
              <strong>显示</strong>
              <small>仅影响镜像上的视觉反馈，不改变实际点击</small>
            </div>
            <div class="effect-row">
              <span class="effect-label"
                ><strong>触控位置</strong><small>显示最近触点在设备上的坐标</small></span
              >
              <el-switch v-model="touchPositionEnabled" size="small" />
            </div>
            <div class="effect-row">
              <span class="effect-label"><strong>点击特效</strong><small>按下触点和长按呼吸环</small></span>
              <el-switch v-model="tapEffectEnabled" size="small" />
            </div>
            <div class="effect-row">
              <span class="effect-label"
                ><strong>波纹</strong><small>点击扩散水波，需开启点击特效</small></span
              >
              <el-switch v-model="rippleEnabled" size="small" :disabled="!tapEffectEnabled" />
            </div>
            <div class="effect-row">
              <span class="effect-label"><strong>滑动特效</strong><small>拖动轨迹和跟随终点圆点</small></span>
              <el-switch v-model="swipeEffectEnabled" size="small" />
            </div>
            <div class="effect-row">
              <span class="effect-label"
                ><strong>脚本触控</strong><small>脚本执行时显示点击/滑动落点，带「脚本」标记</small></span
              >
              <el-switch v-model="scriptEffectEnabled" size="small" />
            </div>
            <div class="effect-actions">
              <el-button size="small" text @click="toggleAllEffects(true)">全开</el-button>
              <el-button size="small" text @click="toggleAllEffects(false)">全关</el-button>
            </div>
          </div>
        </div>
        <el-tooltip content="请求编码器立即输出一个关键帧，用于恢复卡住的画面" placement="bottom">
          <el-button
            size="small"
            text
            :icon="VideoPlay"
            :disabled="!streaming"
            @click="session.requestKeyframe()"
          >
            请求关键帧
          </el-button>
        </el-tooltip>
      </div>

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

      <div class="stage-wrap">
        <div ref="stageRef" class="mirror-stage console-stage" @click="focusPanel">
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
            :enabled="streaming && (tapEffectEnabled || swipeEffectEnabled || scriptEffectEnabled)"
            :tap-enabled="tapEffectEnabled"
            :swipe-enabled="swipeEffectEnabled"
            :ripple-enabled="rippleEnabled"
            :script-enabled="scriptEffectEnabled"
            :target="canvasRef"
          />
          <LiveMarkersOverlay
            v-if="liveMarkerItems.length > 0 && hierarchyGeometry"
            :markers="liveMarkerItems"
            :view-box="hierarchyViewBox"
            :target="canvasRef"
          />
          <img
            v-if="frozen && snapshot.imageUrl.value"
            class="mirror-freeze-img"
            :src="snapshot.imageUrl.value"
            alt="冻结检查画面"
          />
          <div v-if="frozen && snapshot.isFetching.value" class="mirror-freeze-loading">读取快照…</div>
          <MirrorOverlay
            v-if="hierarchyOpen"
            :boxes="overlayBoxes"
            :view-box="hierarchyViewBox"
            :selected-key="selectedHierarchyKey"
            :hovered-key="hoveredHierarchyKey"
            :target="canvasRef"
            @hover="hoveredHierarchyKey = $event"
            @select="selectHierarchy"
            @pointer="onOverlayPointer"
          />
          <el-drawer
            v-model="hierarchyOpen"
            :with-header="false"
            size="min(400px, 94vw)"
            append-to-body
            :modal="false"
            :lock-scroll="false"
            class="hierarchy-side-drawer"
            @closed="onHierarchyDrawerClosed"
          >
            <DeviceHierarchyPanel
              embedded
              :tree="hierarchyTree"
              :selected-key="selectedHierarchyKey"
              :depth="hierarchyDepth"
              :only-clickable="onlyClickable"
              :loading="hierarchyLoading"
              :error="hierarchyError"
              :raw-xml="hierarchyRaw"
              @update:selected-key="selectedHierarchyKey = $event"
              @update:depth="setHierarchyDepth"
              @update:only-clickable="onlyClickable = $event"
              @hover="hoveredHierarchyKey = $event"
              @refresh="refreshHierarchy"
              @close="closeHierarchy"
            />
          </el-drawer>
          <div v-if="frozen" class="stage-freeze-hint">
            <span>冻结检查 · 画面与层级来自同一快照</span>
            <el-button size="small" text @click="unfreeze">继续</el-button>
          </div>
          <MirrorStatusOverlay
            :status="status"
            :error="session.error.value"
            :hello="session.hello.value"
            :has-frame="session.stats.value.decoded > 0"
            @start="session.startMirror()"
            @retry="session.reconnect()"
          />
          <div v-if="hudVisible" class="mirror-hud mirror-hud-left" aria-hidden="true">
            {{ resolutionText }}
          </div>
          <div v-if="hudVisible" class="mirror-hud mirror-hud-right" :title="fpsHint">
            <span class="dot" :class="streaming ? 'live' : 'offline'" />
            <span>{{ fps }} fps</span>
            <span v-if="drawMs > 0">{{ drawMs }} ms</span>
            <span>丢 {{ droppedFrames }}</span>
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
        </div>

        <MirrorActionRail :locked="runLocked || frozen" @key="sendKeySilent" @screenshot="emit('screenshot')" />
      </div>

      <MirrorStatusLine
        :session="session"
        :pending-text="keyboard.pendingText.value"
        :busy="gestures.busy.value"
      />
      <div class="inline-error mirror-errorline" role="alert">{{ actionError ?? session.error.value ?? '' }}</div>
    </template>
  </div>
</template>

<style scoped>
/* 控制台镜像卡：头部 / 工具栏 / 舞台 / 动作栏 / 状态行，密度对齐 v0.2.5 视觉稿。 */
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

.mirror-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  flex-wrap: wrap;
  min-height: 34px;
  padding: 4px 12px;
  border-bottom: 1px solid var(--line);
  color: var(--muted);
  font-size: 11px;
}

.effect-menu-wrap {
  position: relative;
  flex: none;
}

.effect-menu-wrap .count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  margin-left: 4px;
  padding: 0 4px;
  border-radius: 8px;
  background: var(--surface-3);
  color: var(--muted);
  font-family: var(--mono);
  font-size: 9px;
  font-weight: 600;
}

.effect-menu-wrap .count.on {
  background: var(--accent-soft);
  color: var(--accent);
}

.effect-popover {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 45;
  width: 248px;
  padding: 10px;
  border: 1px solid var(--line);
  border-radius: 9px;
  background: var(--surface);
  box-shadow: var(--shadow-md);
}

.effect-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-bottom: 7px;
}

.effect-head strong {
  color: var(--ink);
  font-size: 11.5px;
  font-weight: 650;
}

.effect-head small {
  color: var(--muted-2);
  font-size: 9.5px;
}

.effect-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 0;
  border-bottom: 1px solid var(--line-soft);
}

.effect-row:last-of-type {
  border-bottom: 0;
}

.effect-label {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.effect-label strong {
  color: var(--ink);
  font-size: 11px;
  font-weight: 550;
}

.effect-label small {
  color: var(--muted-2);
  font-size: 9px;
  line-height: 1.4;
}

.effect-actions {
  display: flex;
  gap: 5px;
  margin-top: 7px;
}

.effect-actions .el-button {
  flex: 1;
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

.mirror-toolbar .el-button.is-on {
  color: var(--accent);
  background: var(--accent-soft);
}

.mirror-freeze-img {
  position: absolute;
  inset: 0;
  z-index: 2;
  width: 100%;
  height: 100%;
  object-fit: contain;
  pointer-events: none;
}

.mirror-freeze-loading {
  position: absolute;
  top: 10px;
  left: 10px;
  z-index: 5;
  padding: 4px 8px;
  border-radius: 5px;
  background: rgba(15, 23, 42, 0.72);
  color: #e2e8f0;
  font-size: 10px;
}

.stage-freeze-hint {
  position: absolute;
  bottom: 10px;
  left: 10px;
  z-index: 5;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 6px 3px 9px;
  border: 1px solid rgba(245, 158, 11, 0.5);
  border-radius: 6px;
  background: rgba(15, 23, 42, 0.78);
  color: #fcd34d;
  font-size: 10px;
}

.stage-freeze-hint .el-button {
  color: #fcd34d;
}

.stage-wrap {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 58px;
  grid-template-rows: minmax(0, 1fr);
  flex: 1;
  min-height: 0;
  margin: 8px 8px 0;
  overflow: hidden;
  border: 1px solid #232b36;
  border-radius: 12px;
  background: #0a0c10;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.015);
}

.console-stage {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  border: 0;
  border-radius: 0;
  background: radial-gradient(ellipse at 50% 20%, rgba(61, 78, 101, 0.22), transparent 58%), #0a0c10;
  box-shadow: none;
}

.mirror-canvas {
  max-width: 100%;
  max-height: 100%;
}

/* 脚本运行中：镜像锁定，鼠标显示禁止。 */
.mirror-canvas.is-locked {
  cursor: not-allowed;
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

.stage-fps {
  position: absolute;
  top: 10px;
  left: 10px;
  z-index: 4;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  padding: 0 10px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 12px;
  background: rgba(10, 14, 20, 0.94);
  color: #f8fafc;
  font-family: var(--mono);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.2px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);
  backdrop-filter: blur(6px);
  pointer-events: none;
}

.stage-fps .dot {
  width: 6px;
  height: 6px;
}

.stage-fps .dot.live {
  background: #4ade80;
  box-shadow: 0 0 0 3px rgba(74, 222, 128, 0.16);
}

.stage-fps .mono {
  color: #f8fafc;
  font-size: 10.5px;
  font-weight: 600;
}

.console-mirror :deep(.mirror-statusline) {
  flex: none;
  height: auto;
  min-height: 28px;
  padding: 0 12px;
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
  .mirror-toolbar {
    padding: 4px 8px;
  }

  .stage-wrap {
    grid-template-columns: minmax(0, 1fr) 52px;
    margin: 6px 6px 0;
  }

  .effect-popover {
    right: -4px;
    width: 236px;
  }
}

</style>
