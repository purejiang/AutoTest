<script setup lang="ts">
// 镜像左下悬浮运行控制条：第一行播放/暂停 + 停止 + 计时，第二行节点进度 + 当前节点名。
// 只在运行/暂停/启动中出现，空闲整条隐藏；宽度受 max-width 限制，长节点名省略。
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
  advancing,
  locked,
  monitorVisible,
  pause,
  resume,
  stop,
} = runner

// locked 覆盖启动中、队列衔接中、运行已创建但状态未到等所有「运行中」窗口；
// paused 单独放行，保证暂停后手动干预时控制条仍在。
const visible = computed(() => monitorVisible.value && (locked.value || paused.value))

/** 运行计时：mockup 是 mm:ss.mmm（精确到毫秒），暂停时冻结在 useElapsedClock 的 pausedAt。 */
const timerText = computed(() => {
  const total = Math.max(0, Math.floor(elapsedMs.value))
  const minutes = String(Math.floor(total / 60000)).padStart(2, '0')
  const seconds = String(Math.floor((total % 60000) / 1000)).padStart(2, '0')
  const millis = String(total % 1000).padStart(3, '0')
  return `${minutes}:${seconds}.${millis}`
})

/** 队列衔接窗口没有正在执行的节点，避免继续显示上一项的最后节点。 */
const progressLabel = computed(() => (advancing.value ? '准备下一个脚本…' : currentStepLabel.value))
const stepLabel = computed(() => {
  if (advancing.value) return '队列衔接中'
  return currentStepName.value || '—'
})
</script>

<template>
  <div
    v-if="visible"
    class="console-transport"
    role="status"
    aria-live="polite"
    aria-atomic="true"
  >
    <div class="ttop">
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
        :disabled="!active && !advancing"
        @click="stop()"
      >
        <SignalIcon name="stop" :size="13" />
      </button>

      <span class="tsep" />
      <span class="telapsed">{{ timerText }}</span>
    </div>

    <div class="tmeta">
      <span class="tprogress">{{ progressLabel }}</span>
      <span class="tmeta-sep" aria-hidden="true">·</span>
      <span class="tstep" :title="stepLabel">{{ stepLabel }}</span>
    </div>
  </div>
</template>
