<script setup lang="ts">
// 镜像右侧贴边动作条（设备系统操作唯一入口）：返回 / 桌面 / 最近 / 截图 / 更多。
// 更多里保留全部系统键能力（菜单/通知/音量±/电源/回车/删除/旋转），图标统一用 SignalIcon。
import { onClickOutside, useEventListener } from '@vueuse/core'
import { ref } from 'vue'

import SignalIcon from '@/components/SignalIcon.vue'
import type { SignalIconName } from '@/components/icons'

withDefaults(
  defineProps<{
    locked: boolean
    /** 镜像台处于横屏时动作条改到底部（横排），不挡画面。 */
    landscape?: boolean
  }>(),
  { landscape: false },
)
const emit = defineEmits<{
  key: [key: string]
  screenshot: []
}>()

interface MoreKey {
  key: string
  label: string
  icon: SignalIconName
}

const MORE_KEYS: MoreKey[] = [
  { key: 'menu', label: '菜单', icon: 'layers' },
  { key: 'notification', label: '通知', icon: 'alert' },
  { key: 'volume_up', label: '音量 +', icon: 'volume' },
  { key: 'volume_down', label: '音量 −', icon: 'volume' },
  { key: 'power', label: '电源', icon: 'power' },
  { key: 'rotate', label: '旋转', icon: 'rotate' },
  { key: 'enter', label: '回车', icon: 'keyboard' },
  { key: 'delete', label: '删除', icon: 'trash' },
]

const menuRef = ref<HTMLDivElement | null>(null)
const moreBtnRef = ref<HTMLButtonElement | null>(null)
const menuOpen = ref(false)

onClickOutside(menuRef, () => {
  menuOpen.value = false
})
useEventListener(window, 'keydown', (event: KeyboardEvent) => {
  if (event.key !== 'Escape' || !menuOpen.value) return
  event.stopPropagation()
  menuOpen.value = false
  moreBtnRef.value?.focus()
})

function pickKey(key: string): void {
  menuOpen.value = false
  emit('key', key)
}
</script>

<template>
  <aside :class="['action-rail', { 'is-landscape': landscape }]" aria-label="设备系统快捷键">
    <button type="button" class="rail-btn" aria-label="返回" title="返回" :disabled="locked" @click="emit('key', 'back')">
      <SignalIcon name="arrow-left" :size="17" />
      <span>返回</span>
    </button>
    <button type="button" class="rail-btn" aria-label="桌面" title="桌面" :disabled="locked" @click="emit('key', 'home')">
      <SignalIcon name="home" :size="17" />
      <span>桌面</span>
    </button>
    <button type="button" class="rail-btn" aria-label="最近任务" title="最近任务" :disabled="locked" @click="emit('key', 'recents')">
      <SignalIcon name="grid" :size="17" />
      <span>最近</span>
    </button>
    <button type="button" class="rail-btn accent" aria-label="截图" title="截图" @click="emit('screenshot')">
      <SignalIcon name="camera" :size="17" />
      <span>截图</span>
    </button>
    <div class="rail-divider" />
    <div ref="menuRef" class="more-wrap">
      <button
        ref="moreBtnRef"
        type="button"
        class="rail-btn"
        aria-label="更多系统按键"
        aria-haspopup="menu"
        :aria-expanded="menuOpen"
        title="更多系统按键"
        :disabled="locked"
        @click="menuOpen = !menuOpen"
      >
        <SignalIcon name="more" :size="17" />
        <span>更多</span>
      </button>
      <div v-if="menuOpen" class="more-menu" role="menu" aria-label="系统按键">
        <div class="more-title">系统按键</div>
        <button
          v-for="item in MORE_KEYS"
          :key="item.key"
          type="button"
          class="more-item"
          role="menuitem"
          @click="pickKey(item.key)"
        >
          <SignalIcon :name="item.icon" :size="14" />
          {{ item.label }}
        </button>
      </div>
    </div>
  </aside>
</template>

<style scoped>
/* 动作条永远在最深的镜像台上，保留半透明裸色（不跟应用主题切换）。 */
.action-rail {
  position: absolute;
  top: 50%;
  right: 16px;
  z-index: 5;
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 52px;
  padding: 5px;
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: 13px;
  background: rgba(17, 21, 28, 0.86);
  box-shadow: 0 24px 50px -20px rgba(0, 0, 0, 0.95);
  backdrop-filter: blur(16px);
  transform: translateY(-50%);
}

.rail-btn {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  width: 100%;
  height: 46px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: rgba(255, 255, 255, 0.66);
  font-size: 9.5px;
  font-weight: 500;
  letter-spacing: 0.02em;
  line-height: 1;
  cursor: pointer;
  transition:
    background var(--d1) var(--ease-out),
    color var(--d1) var(--ease-out),
    transform var(--d1) var(--ease-out);
}

.rail-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.08);
  color: #fff;
}

.rail-btn:active:not(:disabled) {
  transform: scale(0.95);
}

.rail-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.rail-btn.accent {
  color: var(--accent);
}

.rail-btn.accent:hover:not(:disabled) {
  background: var(--accent-soft);
  color: var(--accent-hover);
}

.rail-divider {
  width: 24px;
  height: 1px;
  margin: 2px auto;
  background: rgba(255, 255, 255, 0.1);
}

.more-wrap {
  position: relative;
  width: 100%;
}

.more-menu {
  position: absolute;
  right: calc(100% + 8px);
  bottom: 0;
  z-index: 6;
  width: 150px;
  padding: 4px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 10px;
  background: rgba(20, 25, 32, 0.96);
  box-shadow: 0 20px 44px -14px rgba(0, 0, 0, 0.95);
  backdrop-filter: blur(16px);
}

.more-title {
  padding: 5px 8px 6px;
  color: rgba(255, 255, 255, 0.42);
  font-family: var(--mono);
  font-size: 9.5px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.more-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 30px;
  padding: 0 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: rgba(255, 255, 255, 0.76);
  font-size: 11.5px;
  text-align: left;
  cursor: pointer;
}

.more-item:hover {
  background: rgba(255, 255, 255, 0.08);
  color: #fff;
}

/* 横屏：贴底居中横排，图标+文字横排，避免挤在一起；运行中由父级 v-if 隐藏。 */
.action-rail.is-landscape {
  top: auto;
  right: auto;
  bottom: 14px;
  left: 50%;
  flex-direction: row;
  align-items: center;
  gap: 4px;
  width: auto;
  padding: 6px 8px;
  transform: translateX(-50%);
}

.action-rail.is-landscape .rail-btn {
  flex-direction: row;
  gap: 5px;
  width: auto;
  height: 38px;
  padding: 0 10px;
  font-size: 10px;
  white-space: nowrap;
}

.action-rail.is-landscape .rail-btn:active:not(:disabled) {
  transform: scale(0.97);
}

.action-rail.is-landscape .rail-divider {
  width: 1px;
  height: 22px;
  margin: auto 2px;
}

.action-rail.is-landscape .more-wrap {
  width: auto;
}

.action-rail.is-landscape .more-wrap > .rail-btn {
  width: auto;
}

.action-rail.is-landscape .more-menu {
  top: auto;
  right: 0;
  bottom: calc(100% + 8px);
}

@media (max-width: 640px) {
  .action-rail {
    right: 8px;
    width: 48px;
  }

  .action-rail.is-landscape {
    right: auto;
    left: 50%;
    bottom: 8px;
    width: auto;
    flex-direction: row;
    padding: 4px 6px;
    transform: translateX(-50%);
  }

  .action-rail.is-landscape .rail-btn {
    padding: 0 7px;
    font-size: 9px;
  }

  .rail-btn {
    height: 42px;
    font-size: 9px;
  }

  .more-menu {
    width: 136px;
  }
}
</style>