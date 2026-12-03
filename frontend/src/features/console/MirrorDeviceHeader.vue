<script setup lang="ts">
// 镜像台单行头部（对齐 v0.3 mockup 42px）：
// 左「设备状态点 + 名称 + serial + 实时镜像」，右「设备（窄窗）/ 显示 / 重连 / 断开」。
// 设备切换只走左列（或 ≤1080 的设备抽屉）；显示菜单收纳四个高频特效开关 +
// 预览特效、更多显示设置，以及从旧 toolbar 移进来的「请求关键帧 / 冻结检查」。
import { onClickOutside, useEventListener } from '@vueuse/core'
import { computed, ref } from 'vue'

import type { Device } from '@/types/api'
import SignalIcon from '@/components/SignalIcon.vue'

import type { DisplayPrefName } from '../mirror/lib/displayPrefs'

const props = withDefaults(
  defineProps<{
    serial: string
    selectedDevice: Device | null
    idle: boolean
    starting: boolean
    streaming: boolean
    frozen: boolean
    hierarchyOpen: boolean
    displayPrefs: Record<DisplayPrefName, boolean>
    scriptEffect: boolean
  }>(),
  { selectedDevice: null },
)

const emit = defineEmits<{
  'update-pref': [name: DisplayPrefName, value: boolean]
  'update-script-effect': [value: boolean]
  'preview-effects': []
  'request-keyframe': []
  'toggle-freeze': []
  'open-settings': []
  'open-device-drawer': []
  'refresh-mirror': []
  'stop-mirror': []
}>()

const displayOpen = ref(false)
const displayWrapRef = ref<HTMLDivElement | null>(null)
const displayBtnRef = ref<HTMLButtonElement | null>(null)

onClickOutside(displayWrapRef, () => {
  displayOpen.value = false
})
useEventListener(window, 'keydown', (event: KeyboardEvent) => {
  if (event.key !== 'Escape' || !displayOpen.value) return
  event.stopPropagation()
  displayOpen.value = false
  displayBtnRef.value?.focus()
})

const DISPLAY_ROWS: ReadonlyArray<{ name: DisplayPrefName; label: string }> = [
  { name: 'touchPosition', label: '显示触控位置' },
  { name: 'touchRipple', label: '显示点击波纹' },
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

function requestKeyframe(): void {
  displayOpen.value = false
  emit('request-keyframe')
}

function toggleFreeze(): void {
  displayOpen.value = false
  emit('toggle-freeze')
}
</script>

<template>
  <header class="mirror-head">
    <div class="mh-device" :title="`${deviceName} · ${serial}`">
      <span class="dot" :class="deviceDot" aria-hidden="true" />
      <span class="mh-name">{{ deviceName }}</span>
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
        <button
          type="button"
          class="dp-btn"
          :disabled="!streaming"
          @click="requestKeyframe"
        >
          请求关键帧
        </button>
        <button
          type="button"
          class="dp-btn"
          :disabled="!streaming && !frozen"
          @click="toggleFreeze"
        >
          {{ frozen ? '继续（取消冻结）' : '冻结检查' }}
        </button>
        <p v-if="hierarchyOpen" class="dp-hint">冻结后画面与层级来自同一快照。</p>
      </div>
    </div>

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