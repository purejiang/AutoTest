<script setup lang="ts">
// 控制台左列：设备列表 + 快捷脚本（+ 全部脚本入口）。
// 设备切换/连接/刷新由页面处理；本组件只发事件，不自己调路由。
import { computed } from 'vue'

import { useScripts } from '@/api/scripts'
import type { Device, Script } from '@/types/api'
import { deviceLabel } from '@/lib/format'
import SignalIcon from '@/components/SignalIcon.vue'

const props = withDefaults(
  defineProps<{
    devices: Device[]
    selectedSerial: string | null
    loading?: boolean
    /** 运行中锁定切换设备（队列/单脚本执行时）。 */
    locked?: boolean
  }>(),
  { loading: false, locked: false },
)

const emit = defineEmits<{
  select: [serial: string]
  connect: []
  refresh: []
  runScript: [script: Script]
  openScripts: []
}>()

const scriptsQuery = useScripts({ limit: 6, offset: 0 })
const scripts = computed<Script[]>(() => scriptsQuery.data.value?.items ?? [])

const onlineCount = computed(() => props.devices.filter((device) => device.state === 'device').length)

interface DeviceStateView {
  text: string
  tone: string
  dot: string
}

function stateOf(device: Device): DeviceStateView {
  if (device.state === 'unauthorized') return { text: '未授权', tone: 'amber', dot: 'paused' }
  if (device.state !== 'device') return { text: '离线', tone: 'gray', dot: 'offline' }
  if (device.busy) return { text: '占用中', tone: 'amber', dot: 'busy' }
  return { text: '已授权', tone: 'green', dot: 'online' }
}

function subtitleOf(device: Device): string {
  const android = device.android_version ? `Android ${device.android_version}` : ''
  return [device.serial, android].filter(Boolean).join(' · ')
}

function pickDevice(device: Device): void {
  if (props.locked || device.serial === props.selectedSerial) return
  emit('select', device.serial)
}

function scriptMeta(script: Script): string {
  const steps = script.step_count ?? script.data?.steps?.length ?? 0
  const vars = Object.keys(script.data?.variables ?? {}).length
  return [`${steps} 步`, vars > 0 ? `${vars} 变量` : '无变量'].join(' · ')
}
</script>

<template>
  <div class="console-devcol-body">
    <div class="console-pane-head">
      <span class="title">设备</span>
      <span class="console-xs">{{ onlineCount }}/{{ devices.length }}</span>
      <span class="spacer" />
      <button type="button" class="console-icon-btn sm" title="连接设备" @click="emit('connect')">
        <SignalIcon name="plus" :size="14" label="连接设备" />
      </button>
      <button
        type="button"
        class="console-icon-btn sm"
        title="刷新设备"
        :disabled="loading"
        @click="emit('refresh')"
      >
        <SignalIcon name="refresh" :size="14" label="刷新设备" />
      </button>
    </div>

    <div class="console-devlist">
      <button
        v-for="device in devices"
        :key="device.serial"
        type="button"
        :class="['console-device', { 'is-active': device.serial === selectedSerial }]"
        :aria-current="device.serial === selectedSerial ? 'true' : undefined"
        :disabled="locked && device.serial !== selectedSerial"
        @click="pickDevice(device)"
      >
        <span class="dev-thumb">
          <SignalIcon name="phone" :size="16" />
          <span class="dot" :class="stateOf(device).dot" />
        </span>
        <span class="dev-main">
          <span class="dev-name">
            <span class="name-text">{{ deviceLabel(device) }}</span>
            <span :class="['tag', stateOf(device).tone]">{{ stateOf(device).text }}</span>
          </span>
          <span class="dev-sub">{{ subtitleOf(device) }}</span>
        </span>
        <SignalIcon name="chev-right" :size="13" />
      </button>

      <p v-if="devices.length === 0 && !loading" class="console-dev-empty">
        还没有可用的设备。<br />用 USB 连接并授权调试，或连接网络设备。
      </p>
    </div>

    <div class="console-pane-head">
      <span class="title">快捷脚本</span>
      <span class="spacer" />
      <button type="button" class="console-icon-btn sm" title="打开脚本页" @click="emit('openScripts')">
        <SignalIcon name="external" :size="14" label="打开脚本页" />
      </button>
    </div>

    <div class="console-quick">
      <button
        v-for="script in scripts"
        :key="script.id"
        type="button"
        class="console-quick-row"
        :disabled="locked || !selectedSerial"
        :title="selectedSerial ? `在 ${deviceLabel(devices.find((d) => d.serial === selectedSerial) ?? { serial: selectedSerial })} 上运行` : '先选择设备'"
        @click="emit('runScript', script)"
      >
        <span class="qmain">
          <span class="qname">{{ script.name || script.id }}</span>
          <span class="qsub">{{ scriptMeta(script) }}</span>
        </span>
        <span class="qplay"><SignalIcon name="play" :size="13" /></span>
      </button>

      <p v-if="scripts.length === 0 && !scriptsQuery.isPending.value" class="console-dev-hint">
        还没有脚本，先到脚本页新建或录制。
      </p>

      <button type="button" class="console-quick-all" @click="emit('openScripts')">
        全部脚本
        <SignalIcon name="chev-right" :size="13" />
      </button>
    </div>

    <div class="console-dev-hint console-devcol-foot">
      队列执行在右侧「自动控制」。运行中设备与队列会锁定。
    </div>
  </div>
</template>