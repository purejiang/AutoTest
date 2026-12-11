<script setup lang="ts">
import { Lock, VideoPause } from '@element-plus/icons-vue'
import { computed } from 'vue'

import type { RunHintPlacement } from '../lib/runHintPlacement'

const props = defineProps<{
  mode: 'locked' | 'paused'
  placement: RunHintPlacement
}>()

const locked = computed(() => props.mode === 'locked')

// 沿用原有文案，只放大字号：横排/竖排都显示同一句，不拆成新的标题/副标题。
const text = computed(() =>
  locked.value
    ? '脚本运行中 · 镜像已锁定，暂停后可手动干预'
    : '脚本已暂停 · 手动干预开启（操作会留痕）',
)

const classes = computed(() => {
  const placement = props.placement
  const extra: Record<string, boolean> = {}
  if (placement.kind === 'pill' || placement.kind === 'strip') extra[`is-${placement.edge}`] = true
  return ['mirror-run-hint', `is-${placement.kind}`, { 'is-paused': !locked.value, ...extra }]
})

const positionStyle = computed(() => {
  const placement = props.placement
  if (placement.kind !== 'pill' && placement.kind !== 'strip') return undefined
  return { left: `${placement.x}px`, top: `${placement.y}px` }
})
</script>

<template>
  <div
    v-if="placement.kind !== 'hidden'"
    :class="classes"
    :style="positionStyle"
    role="status"
    aria-live="polite"
  >
    <el-icon :size="13" class="mirror-run-hint-icon">
      <Lock v-if="locked" />
      <VideoPause v-else />
    </el-icon>
    <span class="mirror-run-hint-text">{{ text }}</span>
  </div>
</template>

<style scoped>
/* 运行提示属于始终深色的镜像舞台/叠加层，按约定允许硬编码深色。 */
.mirror-run-hint {
  z-index: 6;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 1px solid rgba(148, 163, 184, 0.42);
  border-radius: var(--r-xl);
  background: rgba(10, 14, 20, 0.94);
  color: #f8fafc;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.34);
  backdrop-filter: blur(6px);
  pointer-events: none;
}

.mirror-run-hint.is-paused {
  border-color: #fbbf24;
}

.mirror-run-hint-icon {
  flex: none;
  color: #cbd5e1;
}

.mirror-run-hint.is-paused .mirror-run-hint-icon {
  color: #fbbf24;
}

.mirror-run-hint-text {
  font-size: 12px;
  line-height: 1.25;
  white-space: nowrap;
}

/* 横排：落在画面下方的留白里（优先）或上方 */
.mirror-run-hint.is-pill {
  position: absolute;
  padding: 5px 10px;
  transform: translate(-50%, -50%);
}

/* 竖排：落在画面右侧（优先）或左侧的留白里，同一句文字竖向排，图标在顶部 */
.mirror-run-hint.is-strip {
  position: absolute;
  flex-direction: column;
  gap: 4px;
  padding: 6px 5px;
  transform: translate(-50%, -50%);
}

.mirror-run-hint.is-strip .mirror-run-hint-text {
  writing-mode: vertical-rl;
  text-orientation: mixed;
  letter-spacing: 0.5px;
}

/* 舞台外整行横幅：画面完全不遮挡；窄屏允许换行 */
.mirror-run-hint.is-bar {
  position: static;
  display: flex;
  justify-content: center;
  margin: 6px 8px 0;
  padding: 5px 10px;
  border-color: #232b36;
  border-radius: var(--r-xl);
  background: #0f141b;
}

.mirror-run-hint.is-bar .mirror-run-hint-text {
  min-width: 0;
  text-align: center;
  white-space: normal;
}
</style>
