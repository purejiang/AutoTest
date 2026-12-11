<script setup lang="ts">
// 控制台左列（v0.3 mockup）：今日概览 + 设备列表 + 快捷脚本。
// 设备切换/连接/刷新/断开由页面处理；本组件只发事件，不自己调路由。
import dayjs from 'dayjs'
import { computed } from 'vue'

import { useRuns } from '@/api/runs'
import { useScripts } from '@/api/scripts'
import type { Device, Run, Script } from '@/types/api'
import { deviceLabel, formatDuration, formatRelative, runDurationMs } from '@/lib/format'
import { isTerminalRunStatus } from '@/lib/runStatus'
import SignalIcon from '@/components/SignalIcon.vue'

const props = withDefaults(
  defineProps<{
    devices: Device[]
    selectedSerial: string | null
    loading?: boolean
    /** 运行中锁定切换设备（队列/单脚本执行时）。 */
    locked?: boolean
    /** 作为 ≤1080 设备抽屉内容时，头部显示关闭按钮。 */
    closable?: boolean
  }>(),
  { loading: false, locked: false, closable: false },
)

const emit = defineEmits<{
  select: [serial: string]
  connect: []
  refresh: []
  runScript: [script: Script]
  openScripts: []
  disconnect: [device: Device]
  close: []
}>()

// 快捷脚本只列启用的（禁用的后端会拒绝运行）。
const scriptsQuery = useScripts({ limit: 6, offset: 0, enabled: 'true' })
const scripts = computed<Script[]>(() => scriptsQuery.data.value?.items ?? [])
const runsQuery = useRuns({ limit: 50, offset: 0 })
const runs = computed<Run[]>(() => runsQuery.data.value?.items ?? [])

interface DeviceStateView {
  text: string
  tag: string | null
  dot: string
}

function stateOf(device: Device): DeviceStateView {
  if (device.state === 'unauthorized') return { text: '未授权', tag: 'amber', dot: 'paused' }
  if (device.state !== 'device') return { text: '离线', tag: null, dot: 'offline' }
  if (device.busy) return { text: '占用中', tag: 'amber', dot: 'busy' }
  return { text: '已授权', tag: 'green', dot: 'online' }
}

function subtitleOf(device: Device): string {
  const state = stateOf(device)
  if (device.state === 'device') {
    const android = device.android_version ? `Android ${device.android_version}` : ''
    return [device.serial, android].filter(Boolean).join(' · ')
  }
  // 网络设备显示「未连接」，USB/模拟器显示「离线」（对齐 mockup 文案）。
  const suffix = device.state === 'unauthorized' ? '未授权' : device.serial.includes(':') ? '未连接' : '离线'
  return `${device.serial} · ${suffix}`
}

function pickDevice(device: Device): void {
  if (props.locked || device.serial === props.selectedSerial) return
  emit('select', device.serial)
}

function scriptMeta(script: Script): string {
  const steps = script.step_count ?? script.data?.steps?.length ?? 0
  const last = script.last_run
  const lastText = last ? formatRelative(last.ended_at || last.started_at || last.created_at) : '未运行'
  return `${steps} 步 · ${lastText}`
}

// 今日概览：GET /runs 最近 50 条本地聚合（服务端没有「今日统计」接口，不新增后端）。
const TODAY_SAMPLE = 50
const todayRuns = computed(() => {
  const today = dayjs()
  return runs.value
    .filter((run) => {
      const at = dayjs(run.started_at || run.created_at)
      return at.isValid() && at.isSame(today, 'day')
    })
    .slice(0, TODAY_SAMPLE)
})
const todayFinished = computed(() => todayRuns.value.filter((run) => isTerminalRunStatus(run.status)))
const todayPassed = computed(
  () => todayFinished.value.filter((run) => run.status === 'succeeded').length,
)
const todayRate = computed(() =>
  todayFinished.value.length > 0
    ? Math.round((todayPassed.value / todayFinished.value.length) * 100)
    : 0,
)
const todayDuration = computed(() =>
  todayRuns.value.reduce((total, run) => total + (runDurationMs(run) ?? 0), 0),
)
const todayFailed = computed(
  () => todayRuns.value.filter((run) => run.status === 'failed' || run.status === 'aborted').length,
)
const todayTitle = computed(
  () => `按最近 ${TODAY_SAMPLE} 条运行本地聚合：${todayRuns.value.length} 次运行`, 
)
</script>

<template>
  <div class="console-devcol-body">
    <!-- 今日概览置顶：先看执行结果，再选设备、跑脚本 -->
    <div class="console-today" :title="todayTitle">
      <div class="console-today-head">
        <span>今日</span>
        <span class="mono">{{ todayRuns.length }} 次运行</span>
      </div>
      <div class="console-today-metrics">
        <div class="console-today-metric">
          <b>{{ todayRate }}%</b>
          <span>通过率</span>
        </div>
        <div class="console-today-metric">
          <b>{{ formatDuration(todayDuration) }}</b>
          <span>总耗时</span>
        </div>
        <div class="console-today-metric" :class="{ danger: todayFailed > 0 }">
          <b>{{ todayFailed }}</b>
          <span>失败</span>
        </div>
      </div>
    </div>

    <div class="console-pane-head">
      <span class="title">设备</span>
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
      <button
        v-if="closable"
        type="button"
        class="console-icon-btn sm"
        title="关闭设备抽屉"
        @click="emit('close')"
      >
        <SignalIcon name="x" :size="14" label="关闭设备抽屉" />
      </button>
    </div>

    <div class="console-devlist">
      <div
        v-for="device in devices"
        :key="device.serial"
        role="button"
        :tabindex="0"
        :class="['console-device', { 'is-active': device.serial === selectedSerial }]"
        :aria-current="device.serial === selectedSerial ? 'true' : undefined"
        :aria-disabled="locked && device.serial !== selectedSerial ? 'true' : undefined"
        @click="pickDevice(device)"
        @keydown.enter.prevent="pickDevice(device)"
        @keydown.space.prevent="pickDevice(device)"
      >
        <span class="dev-thumb">
          <SignalIcon name="phone" :size="16" />
          <span class="dot" :class="stateOf(device).dot" />
        </span>
        <span class="dev-main">
          <span class="dev-name">
            <span class="name-text">{{ deviceLabel(device) }}</span>
            <span v-if="stateOf(device).tag" :class="['tag', stateOf(device).tag]">
              {{ stateOf(device).text }}
            </span>
          </span>
          <span class="dev-sub">{{ subtitleOf(device) }}</span>
        </span>
        <span class="dev-actions">
          <button
            v-if="device.serial.includes(':')"
            type="button"
            class="dev-disconnect"
            title="断开网络设备"
            aria-label="断开网络设备"
            :disabled="locked"
            @click.stop="emit('disconnect', device)"
          >
            <SignalIcon name="x" :size="12" />
          </button>
          <SignalIcon name="chev-right" :size="13" />
        </span>
      </div>

      <p v-if="devices.length === 0 && loading" class="console-dev-empty">正在读取设备列表…</p>
      <p v-else-if="devices.length === 0" class="console-dev-empty">
        还没有可用的设备。<br />用 USB 连接并授权调试，或连接网络设备。
      </p>
    </div>

    <div class="console-pane-head console-quick-head">
      <span class="title">快捷脚本</span>
      <span class="spacer" />
      <button type="button" class="console-icon-btn sm" title="打开脚本页" @click="emit('openScripts')">
        <SignalIcon name="plus" :size="14" label="打开脚本页" />
      </button>
    </div>

    <div class="console-quick">
      <button
        v-for="script in scripts"
        :key="script.id"
        type="button"
        class="console-quick-row"
        :disabled="locked || !selectedSerial"
        :title="selectedSerial ? `运行「${script.name || script.id}」` : '先选择设备'"
        @click="emit('runScript', script)"
      >
        <SignalIcon name="script" :size="14" class="qico" />
        <span class="qmain">
          <span class="qname">{{ script.name || script.id }}</span>
          <span class="qsub">{{ scriptMeta(script) }}</span>
        </span>
        <SignalIcon name="chev-right" :size="13" class="qchev" />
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
  </div>
</template>
