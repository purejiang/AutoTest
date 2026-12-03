<script setup lang="ts">
// 状态栏纯展示层：只吃 props / 发事件，数据组装在 AppStatusBar。
// 状态一律「圆点 + 文案」双编码，颜色不单独承载语义。
import { computed } from 'vue'

import {
  deviceDot,
  deviceText,
  healthText,
  runDot,
  runText,
  HEALTH_META,
  type StatusBarDeviceState,
  type StatusBarHealth,
  type StatusBarRun,
} from './statusBar'

const props = withDefaults(
  defineProps<{
    health: StatusBarHealth
    healthLines?: string[]
    host?: string
    deviceLabel?: string | null
    deviceState?: StatusBarDeviceState
    run?: StatusBarRun | null
  }>(),
  {
    healthLines: () => [],
    host: '',
    deviceLabel: null,
    deviceState: 'none',
    run: null,
  },
)

const emit = defineEmits<{ 'open-health': []; 'open-palette': [] }>()

const healthDotClass = computed(() => HEALTH_META[props.health].dot)
const healthLabel = computed(() => healthText(props.health, props.host))
const deviceDotClass = computed(() => deviceDot(props.deviceState))
const deviceLabelText = computed(() => deviceText(props.deviceState, props.deviceLabel))
const runLabel = computed(() => runText(props.run))
const runDotClass = computed(() => runDot(props.run))
</script>

<template>
  <footer class="statusbar" aria-label="状态栏">
    <el-tooltip placement="top-start" popper-class="health-tooltip" :disabled="healthLines.length === 0">
      <template #content>
        <div v-for="(line, index) in healthLines" :key="index" class="health-tooltip-line">
          {{ line }}
        </div>
      </template>
      <button type="button" class="sb-btn" @click="emit('open-health')">
        <span class="dot" :class="healthDotClass" />
        <span>{{ healthLabel }}</span>
      </button>
    </el-tooltip>

    <span class="sb-sep" />

    <span class="sb-item">
      <span class="dot" :class="deviceDotClass" />
      <span class="truncate">{{ deviceLabelText }}</span>
    </span>

    <span class="sb-sep" />

    <span class="sb-item sb-run" :class="{ 'is-running': run !== null }" aria-live="polite">
      <span class="dot" :class="runDotClass" />
      <span>正在执行脚本：</span><b>{{ runLabel }}</b>
    </span>

    <span class="push" />

    <button type="button" class="sb-item sb-btn" title="打开命令面板（⌘K）" @click="emit('open-palette')">
      ⌘K 命令面板
    </button>
  </footer>
</template>
