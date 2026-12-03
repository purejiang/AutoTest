<script setup lang="ts">
// 镜像左下运行控制条：只在运行/暂停/停止过程中出现，空闲时整条隐藏。
// runner 由 ConsolePage 注入；按钮只发控制命令，不直接调 API。
import { computed } from 'vue'

import SignalIcon from '@/components/SignalIcon.vue'

import { useConsoleRunner } from '../lib/consoleContext'

const runner = useConsoleRunner()
const {
  runTitle,
  currentStepLabel,
  currentStepName,
  elapsedText,
  active,
  paused,
  starting,
  monitorVisible,
  progressPercent,
  pause,
  resume,
  stop,
} = runner

const visible = computed(() => monitorVisible.value && (active.value || starting.value))
const percent = computed(() => Math.max(0, Math.min(100, Math.round(progressPercent.value))))
</script>

<template>
  <div v-if="visible" class="console-transport" role="status" aria-live="polite">
    <span class="tstate">
      <span class="dot" :class="paused ? 'paused' : 'live'" />
      {{ starting ? '启动中' : paused ? '已暂停' : '运行中' }}
    </span>
    <span class="tstep">{{ elapsedText }}</span>
    <span class="tstep">{{ currentStepLabel }}</span>
    <span v-if="currentStepName" class="tstep tstep-name" :title="runTitle">{{ currentStepName }}</span>
    <span class="tbar"><i :style="{ width: `${percent}%` }" /></span>
    <button
      v-if="!paused"
      type="button"
      class="tbtn"
      title="暂停运行"
      :disabled="!active || starting"
      @click="pause()"
    >
      <SignalIcon name="pause" :size="13" label="暂停" />
    </button>
    <button v-else type="button" class="tbtn" title="继续运行" @click="resume()">
      <SignalIcon name="play" :size="13" label="继续" />
    </button>
    <button type="button" class="tbtn tbtn-stop" title="停止运行" :disabled="!active" @click="stop()">
      <SignalIcon name="stop" :size="13" label="停止" />
    </button>
  </div>
</template>