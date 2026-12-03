<script setup lang="ts">
// 镜像左下运行控制条（mockup transport）：播放/暂停 + 停止 + 计时 + 状态 + 当前步。
// 只在运行/暂停/启动中出现，空闲整条隐藏；停止/重跑等终态操作在左列监控底部。
import { computed } from 'vue'

import SignalIcon from '@/components/SignalIcon.vue'

import { useConsoleRunner } from '../lib/consoleContext'

const runner = useConsoleRunner()
const {
  currentStepLabel,
  currentStepName,
  elapsedMs,
  active,
  paused,
  starting,
  monitorVisible,
  pause,
  resume,
  stop,
} = runner

const visible = computed(() => monitorVisible.value && (active.value || starting.value))
const stateText = computed(() => (starting.value ? '启动中' : paused.value ? '已暂停' : '运行中'))

/** 运行计时：mockup 是 mm:ss.mmm（精确到毫秒），暂停时冻结在 useElapsedClock 的 pausedAt。 */
const timerText = computed(() => {
  const total = Math.max(0, Math.floor(elapsedMs.value))
  const minutes = String(Math.floor(total / 60000)).padStart(2, '0')
  const seconds = String(Math.floor((total % 60000) / 1000)).padStart(2, '0')
  const millis = String(total % 1000).padStart(3, '0')
  return `${minutes}:${seconds}.${millis}`
})
</script>

<template>
  <div v-if="visible" class="console-transport" role="status" aria-live="polite" aria-atomic="true">
    <button
      v-if="paused"
      type="button"
      class="tbtn tbtn-primary"
      title="继续运行"
      aria-label="继续运行"
      @click="resume()"
    >
      <SignalIcon name="play" :size="13" />
    </button>
    <button
      v-else
      type="button"
      class="tbtn tbtn-primary"
      title="暂停运行"
      aria-label="暂停运行"
      :disabled="!active || starting"
      @click="pause()"
    >
      <SignalIcon name="pause" :size="13" />
    </button>
    <button
      type="button"
      class="tbtn"
      title="停止运行"
      aria-label="停止运行"
      :disabled="!active"
      @click="stop()"
    >
      <SignalIcon name="stop" :size="13" />
    </button>

    <span class="tsep" />
    <span class="telapsed">{{ timerText }}</span>
    <span class="tsep" />
    <span class="tstate">
      <span class="dot" :class="paused ? 'paused' : 'live'" />
      {{ stateText }}
    </span>
    <span class="tsep" />
    <span class="tstep" :title="currentStepName">{{ currentStepLabel }}</span>
  </div>
</template>