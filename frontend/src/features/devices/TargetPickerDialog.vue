<script setup lang="ts">
// 从当前屏幕截图里拾取「坐标」或「元素」，回填到脚本节点的 Target。
// 弹窗是编排方（角色同控制台的 MirrorStage）：设备选择 / 快照取数 / 拾取状态都在这里，
// 布局 = 左截图舞台（ScreenInspector）+ 右层级面板（DeviceHierarchyPanel variant="embedded"）+
// 底部拾取操作栏（TargetPickBar）。层级面板与控制台「设备层级」抽屉是同一个组件。
// 弹窗自带设备选择：脚本页没有设备上下文，默认用控制台选中的设备，否则取第一台在线设备。
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'

import { describeApiError } from '@/api/client'
import { useDeviceSnapshot, useDevices } from '@/api/devices'
import { useUiStore } from '@/stores/ui'
import type { Device, Target } from '@/types/api'

import DeviceHierarchyPanel from './DeviceHierarchyPanel.vue'
import ScreenInspector from './ScreenInspector.vue'
import TargetPickBar from './TargetPickBar.vue'
import { boundsOf, buildInspectorTree, computeScale } from './lib/hierarchy'

const props = withDefaults(
  defineProps<{
    open: boolean
    /** 当前编辑的是元素定位还是坐标定位：决定拾取面板可回填的结果。 */
    pickMode?: 'element' | 'point'
    title?: string
  }>(),
  { pickMode: 'element', title: '从截图选择坐标 / 元素' },
)

const emit = defineEmits<{ close: []; pick: [target: Target] }>()

const router = useRouter()
const ui = useUiStore()

const devicesQuery = useDevices({
  enabled: computed(() => props.open),
  refetchInterval: false,
})
const devices = computed<Device[]>(() => {
  const list = [...(devicesQuery.data.value ?? [])]
  return list.sort((a, b) => {
    const rank = (device: Device): number => (device.state === 'device' ? 0 : 1)
    return rank(a) - rank(b) || a.serial.localeCompare(b.serial)
  })
})

const serial = ref<string | null>(null)

function deviceLabel(device: Device): string {
  const name = [device.brand, device.model].filter(Boolean).join(' ') || device.serial
  return device.state === 'device' ? `${name} · ${device.serial}` : `${name} · ${device.serial}（离线）`
}

/** 打开时选一台可用的设备：优先控制台当前设备。 */
function resolveSerial(): void {
  const list = devices.value
  const preferred = ui.selectedSerial
  if (preferred && list.some((device) => device.serial === preferred)) {
    serial.value = preferred
    return
  }
  const online = list.find((device) => device.state === 'device')
  serial.value = online?.serial ?? list[0]?.serial ?? preferred ?? null
}

const snapshot = useDeviceSnapshot(serial, {
  enabled: computed(() => props.open && Boolean(serial.value)),
  // 原始 XML 供层级面板「原始 XML」页签展示选中元素（raw=true 后端仍只 dump 一次）。
  raw: true,
})
const { imageUrl, hierarchy, isFetching, error } = snapshot

const treeRoot = computed(() => hierarchy.value?.node ?? null)
const tree = computed(() => buildInspectorTree(treeRoot.value))
const hierarchyMs = computed(() => hierarchy.value?.elapsedMs ?? null)
const hierarchyRaw = computed(() => hierarchy.value?.raw ?? null)
const hierarchyRawUnavailable = computed(() => hierarchy.value?.rawUnavailable ?? null)
const errorText = computed(() => (error.value ? describeApiError(error.value) : null))

// ---------------------------------------------------------------- 拾取状态（舞台 / 面板受控）

const selectedKey = ref<string | null>(null)
const hoverKey = ref<string | null>(null)
/** 叠加框画到第几层；Infinity = 全部（层级面板的深度筛选也读写它）。 */
const depth = ref(Number.POSITIVE_INFINITY)
const onlyClickable = ref(false)
/** 点击截图的位置（设备坐标）。 */
const pickPoint = ref<{ x: number; y: number } | null>(null)

/** 截图舞台暴露的截图原始尺寸（用于还原源设备分辨率）。 */
interface StageExpose {
  screenshotSize: [number, number] | null
}
const stageRef = ref<StageExpose | null>(null)

/**
 * 源设备分辨率：沿用旧 ScreenInspector 的换算（设备坐标 = 截图坐标 / scale，
 * 所以源分辨率 = 截图尺寸 / scale）；截图还没加载时退回层级根节点 bounds（正常两者一致）。
 */
const sourceScreen = computed<[number, number] | null>(() => {
  const size = stageRef.value?.screenshotSize
  if (size) {
    const { sx, sy } = computeScale(tree.value, size[0], size[1])
    return [
      Math.max(1, Math.round(size[0] / (sx || 1))),
      Math.max(1, Math.round(size[1] / (sy || 1))),
    ]
  }
  const root = treeRoot.value
  if (!root) return null
  const [x1, y1, x2, y2] = boundsOf(root)
  const width = Math.round(x2 - x1)
  const height = Math.round(y2 - y1)
  return width > 0 && height > 0 ? [width, height] : null
})

/** 刷新 / 换设备后节点 key 与拾取位置都失效。 */
function resetPick(): void {
  selectedKey.value = null
  hoverKey.value = null
  pickPoint.value = null
}

watch(
  () => props.open,
  (open) => {
    if (!open) return
    resolveSerial()
    resetPick()
    depth.value = Number.POSITIVE_INFINITY
    onlyClickable.value = false
  },
  { immediate: true },
)

watch(devices, () => {
  if (!props.open) return
  const current = serial.value
  if (current && devices.value.some((device) => device.serial === current)) return
  resolveSerial()
})

watch(tree, () => resetPick())

/** 点截图或点层级树都会走到这里：选中节点，比当前深度更深时自动展开面板。 */
function onSelect(key: string | null): void {
  selectedKey.value = key
  if (!key) return
  const node = tree.value.flat.find((item) => item.key === key)
  if (node && node.depth > depth.value) depth.value = node.depth
}

function onPickPoint(point: { x: number; y: number }): void {
  pickPoint.value = { x: Math.round(point.x), y: Math.round(point.y) }
}

function setDepth(value: number): void {
  depth.value = value
}

function setOnlyClickable(value: boolean): void {
  onlyClickable.value = value
}

async function refresh(): Promise<void> {
  await snapshot.refetch()
}

function applyTarget(target: Target): void {
  emit('pick', target)
  emit('close')
}

function onApplyElement(target: Target): void {
  applyTarget(target)
}

/** 坐标模式：设备坐标 + 源设备分辨率（回放端按当前屏幕比例换算）。 */
function onApplyPoint(): void {
  const point = pickPoint.value
  if (!point) return
  const target: Target = { by: 'point', x: point.x, y: point.y }
  const screen = sourceScreen.value
  if (screen) target.source_screen = screen
  applyTarget(target)
}

function goConsole(): void {
  emit('close')
  void router.push('/console')
}
</script>

<template>
  <el-dialog
    :model-value="open"
    :title="title"
    width="1180px"
    append-to-body
    destroy-on-close
    class="target-picker-dialog"
    @update:model-value="!$event && emit('close')"
  >
    <div class="picker-head">
      <label class="picker-device">
        <span class="picker-label">设备</span>
        <el-select
          :model-value="serial ?? undefined"
          size="small"
          filterable
          placeholder="选择设备"
          style="width: 320px"
          @update:model-value="serial = $event"
        >
          <el-option
            v-for="device in devices"
            :key="device.serial"
            :value="device.serial"
            :label="deviceLabel(device)"
          />
        </el-select>
      </label>
      <span class="spacer" />
      <span class="hint">拾取的是当前屏幕的静态快照；页面已变化时点「刷新」重新截屏。</span>
    </div>

    <div v-if="!serial" class="picker-empty">
      <el-skeleton v-if="devicesQuery.isPending.value" :rows="4" animated />
      <el-empty v-else description="没有可用设备" :image-size="64">
        <p class="hint">先在控制台连接并选中一台设备，再回来从截图拾取坐标 / 元素。</p>
        <el-button type="primary" size="small" @click="goConsole">去控制台</el-button>
      </el-empty>
    </div>

    <template v-else>
      <div class="picker-body">
        <div class="picker-stage">
          <ScreenInspector
            ref="stageRef"
            :root="treeRoot"
            :image-url="imageUrl"
            :loading="isFetching"
            :error="errorText"
            :hierarchy-ms="hierarchyMs"
            :selected-key="selectedKey"
            :hover-key="hoverKey"
            :depth="depth"
            :only-clickable="onlyClickable"
            :pick-mode="pickMode"
            @refresh="refresh"
            @hover="hoverKey = $event"
            @select="onSelect"
            @pick-point="onPickPoint"
          />
        </div>
        <DeviceHierarchyPanel
          variant="embedded"
          class="picker-tree"
          :tree="tree"
          :selected-key="selectedKey"
          :hovered-key="hoverKey"
          :depth="depth"
          :only-clickable="onlyClickable"
          :loading="isFetching"
          :raw-xml="hierarchyRaw"
          :raw-unavailable="hierarchyRawUnavailable"
          :elapsed-ms="hierarchyMs"
          @update:selected-key="onSelect"
          @update:depth="setDepth"
          @update:only-clickable="setOnlyClickable"
          @hover="hoverKey = $event"
          @refresh="refresh"
        />
      </div>

      <TargetPickBar
        class="picker-bar"
        :pick-mode="pickMode"
        :tree="tree"
        :selected-key="selectedKey"
        :pick-point="pickPoint"
        @apply-element="onApplyElement"
        @apply-point="onApplyPoint"
      />
    </template>
  </el-dialog>
</template>

<style scoped>
.picker-head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}

.picker-device {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.picker-label {
  color: var(--muted);
  font-size: 11px;
  white-space: nowrap;
}

.picker-empty {
  padding: 12px 0;
}

.picker-empty p {
  margin: 0 0 8px;
}

.picker-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 452px;
  gap: 12px;
  align-items: stretch;
  height: min(64vh, 620px);
  min-height: 320px;
  min-width: 0;
}

.picker-stage {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

.picker-tree {
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 8px;
}

.picker-bar {
  margin-top: 10px;
}

:global(.target-picker-dialog) {
  max-width: 96vw;
}

:global(.target-picker-dialog .el-dialog__body) {
  padding-top: 8px;
  max-height: 76vh;
  overflow: auto;
}

@media (max-width: 980px) {
  .picker-body {
    grid-template-columns: minmax(0, 1fr);
    height: auto;
  }

  .picker-stage {
    height: min(52vh, 480px);
  }

  .picker-tree {
    height: 420px;
  }
}

@media (max-width: 720px) {
  .picker-head .hint {
    display: none;
  }

  .picker-device :deep(.el-select) {
    width: 100% !important;
  }
}
</style>
