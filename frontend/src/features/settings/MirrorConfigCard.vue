<script setup lang="ts">
// 镜像画质卡（v0.3 分区样式）：画质预设 + 两列表单行。
// 预设只批量填三项画质（缩放/长边上限/码率），帧率与裁剪独立；改写仍只改设置草稿，
// 由设置页统一 PUT /api/settings（不新增后端 key）。
import { RefreshLeft } from '@element-plus/icons-vue'
import { computed, onMounted, ref } from 'vue'

import type { SettingEntry } from '@/types/api'
import { numberOrNull, settingSourceMeta } from '@/lib/format'
import Notice from '@/components/Notice.vue'
import StatusTag from '@/components/StatusTag.vue'
import AppTabs from '@/components/AppTabs.vue'

import PrefRow from './PrefRow.vue'
import SettingsSection from './SettingsSection.vue'
import {
  bitrateToMbps,
  detectMirrorPreset,
  mbpsToBitrate,
  MIRROR_PRESETS,
  presetPatch,
  type MirrorPreset,
} from './lib/mirrorPresets'

type SettingSource = 'default' | 'file' | 'env'

const props = withDefaults(
  defineProps<{
    values: Record<string, unknown>
    sources: Record<string, SettingSource>
    schema: Record<string, SettingEntry>
    serverVersion?: string
    disabled?: boolean
  }>(),
  { serverVersion: '', disabled: false },
)

const emit = defineEmits<{
  change: [key: string, value: unknown]
  clear: [key: string]
}>()

const scaleIsNative = computed(() => Number(props.values['scrcpy.scale']) >= 100)
const fpsIsUnlimited = computed(() => Number(props.values['scrcpy.max_fps']) === 0)

// 本机显示器刷新率（rAF 采样 ~0.5s）：60Hz 屏幕上「不限帧率」会让设备按 120Hz 推流，
// 解码量翻倍却一帧都显示不出来——提示一个够用的上限。
const displayHz = ref<number | null>(null)
onMounted(() => {
  if (typeof requestAnimationFrame !== 'function' || typeof performance === 'undefined') return
  let frames = 0
  const started = performance.now()
  const tick = (now: number): void => {
    frames += 1
    const elapsed = now - started
    if (elapsed >= 500) {
      displayHz.value = Math.round((frames * 1000) / elapsed)
      return
    }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
})

const fpsOverkill = computed(() => {
  if (!fpsIsUnlimited.value || displayHz.value === null) return null
  if (displayHz.value > 75) return null
  return displayHz.value
})

const mirrorPreset = computed(() => detectMirrorPreset(props.values))

function applyPreset(preset: MirrorPreset): void {
  // 预设只是把画质键批量填进草稿，逐项触发 change；
  for (const [key, value] of Object.entries(presetPatch(preset.value))) emit('change', key, value)
}

function applyFps(fps: number): void {
  emit('change', 'scrcpy.max_fps', fps)
}

// 帧率选项：0 = 不限（scrcpy 默认，也是「跟手」的关键）；常见刷新率做成分段选择。
// 配置/历史值不在列表里时仍作为「当前」项列出，不会把已有设置悄悄改掉。
const FPS_PICKS = [0, 30, 60, 90, 120] as const

const fpsOptions = computed<Array<{ value: number; label: string }>>(() => {
  const options: Array<{ value: number; label: string }> = FPS_PICKS.map((value) => ({
    value,
    label: value === 0 ? '不限' : String(value),
  }))
  const current = numeric('scrcpy.max_fps')
  if (current !== null && !options.some((option) => option.value === current)) {
    options.push({ value: current, label: `${current}` })
  }
  return options
})

function numeric(key: string): number | null {
  const value = Number(props.values[key])
  return Number.isFinite(value) ? value : null
}

function updateNumber(key: string, value: number | null | undefined): void {
  const num = numberOrNull(value)
  if (num === null) return
  emit('change', key, num)
}

const bitrateMbps = computed<number | null>(() => bitrateToMbps(numeric('scrcpy.video_bit_rate')))

function updateBitrate(value: number | null | undefined): void {
  const bps = mbpsToBitrate(value)
  if (bps === null) return
  emit('change', 'scrcpy.video_bit_rate', bps)
}

function cropValue(): string {
  const value = props.values['scrcpy.crop']
  return value === null || value === undefined ? '' : String(value)
}

function limitOf(key: string, field: 'min' | 'max', fallback: number): number {
  const value = props.schema[key]?.[field]
  return typeof value === 'number' ? value : fallback
}

function sourceOf(key: string): SettingSource {
  return props.sources[key] ?? 'default'
}

function sourceMeta(key: string) {
  return settingSourceMeta(sourceOf(key))
}

function sourceTitle(key: string): string {
  const source = sourceOf(key)
  if (source === 'file') return '来自配置文件；点 ↺ 可把该项从配置文件移除（回到默认值/环境变量）'
  if (source === 'env') return '来自环境变量，优先级最高；需取消环境变量并重启进程'
  return '当前使用代码默认值'
}

function hasDefault(key: string): boolean {
  return props.schema[key]?.default !== undefined
}

function defaultLabel(key: string): string {
  const value = props.schema[key]?.default
  if (key === 'scrcpy.video_bit_rate') {
    const mbps = bitrateToMbps(value)
    return mbps === null ? '—' : `${mbps} Mbps`
  }
  if (value === undefined || value === null || value === '') {
    return key === 'scrcpy.crop' ? '不裁剪' : '—'
  }
  return String(value)
}
</script>

<template>
  <SettingsSection title="显示与性能" desc="影响镜像画面质量与资源占用；保存后需停止并重新启动镜像。">
    <template #actions>
      <StatusTag tone="blue">scrcpy {{ serverVersion || '—' }}</StatusTag>
    </template>

    <PrefRow label="画质预设" hint="预设只改画质（缩放/长边上限/码率）；帧率、裁剪独立可调。">
      <template #meta>
        <StatusTag v-if="mirrorPreset === 'custom'" tone="gray">自定义</StatusTag>
      </template>
      <div class="preset-pills" role="group" aria-label="画质预设">
        <button
          v-for="preset in MIRROR_PRESETS"
          :key="preset.value"
          type="button"
          class="preset-pill"
          :class="{ active: mirrorPreset === preset.value }"
          :disabled="disabled"
          :title="`${preset.detail} · ${preset.note}`"
          @click="applyPreset(preset)"
        >
          {{ preset.label }}
        </button>
      </div>
    </PrefRow>

    <PrefRow label="按设备缩放" hint="按设备长边百分比缩放，不放大；100% 使用原生分辨率。">
      <template #meta>
        <StatusTag
          v-if="sourceOf('scrcpy.scale') !== 'default'"
          :tone="sourceMeta('scrcpy.scale').tone"
          :title="sourceTitle('scrcpy.scale')"
        >
          {{ sourceMeta('scrcpy.scale').label }}
        </StatusTag>
        <el-button
          v-if="sourceOf('scrcpy.scale') === 'file'"
          size="small"
          text
          :icon="RefreshLeft"
          title="从配置文件移除该项，回到默认值"
          @click="emit('clear', 'scrcpy.scale')"
        />
      </template>
      <div class="mirror-control">
        <div class="mirror-control-line">
          <el-input-number
            :model-value="numeric('scrcpy.scale')"
            size="small"
            :min="limitOf('scrcpy.scale', 'min', 50)"
            :max="limitOf('scrcpy.scale', 'max', 100)"
            :step="5"
            controls-position="right"
            :disabled="disabled"
            aria-label="按设备缩放百分比"
            @update:model-value="updateNumber('scrcpy.scale', $event)"
          />
          <span class="settings-unit">%</span>
        </div>
        <div v-if="hasDefault('scrcpy.scale')" class="setting-default">
          默认：{{ defaultLabel('scrcpy.scale') }}
        </div>
      </div>
    </PrefRow>

    <PrefRow label="长边上限" hint="缩放后的长边上限；100% 时按原生分辨率，不使用上限。">
      <template #meta>
        <StatusTag
          v-if="sourceOf('scrcpy.max_size') !== 'default'"
          :tone="sourceMeta('scrcpy.max_size').tone"
          :title="sourceTitle('scrcpy.max_size')"
        >
          {{ sourceMeta('scrcpy.max_size').label }}
        </StatusTag>
        <el-button
          v-if="sourceOf('scrcpy.max_size') === 'file'"
          size="small"
          text
          :icon="RefreshLeft"
          title="从配置文件移除该项，回到默认值"
          @click="emit('clear', 'scrcpy.max_size')"
        />
      </template>
      <div class="mirror-control">
        <div class="mirror-control-line">
          <el-input-number
            :model-value="numeric('scrcpy.max_size')"
            size="small"
            :min="limitOf('scrcpy.max_size', 'min', 480)"
            :max="limitOf('scrcpy.max_size', 'max', 4096)"
            :step="10"
            controls-position="right"
            :disabled="disabled || scaleIsNative"
            aria-label="镜像长边上限"
            @update:model-value="updateNumber('scrcpy.max_size', $event)"
          />
          <span class="settings-unit">px</span>
        </div>
        <div v-if="hasDefault('scrcpy.max_size')" class="setting-default">
          默认：{{ defaultLabel('scrcpy.max_size') }}
        </div>
      </div>
    </PrefRow>

    <PrefRow label="帧率" hint="0 = 跟随设备刷新率；帧率与画质预设互不影响。">
      <template #meta>
        <StatusTag
          v-if="sourceOf('scrcpy.max_fps') !== 'default'"
          :tone="sourceMeta('scrcpy.max_fps').tone"
          :title="sourceTitle('scrcpy.max_fps')"
        >
          {{ sourceMeta('scrcpy.max_fps').label }}
        </StatusTag>
        <el-button
          v-if="sourceOf('scrcpy.max_fps') === 'file'"
          size="small"
          text
          :icon="RefreshLeft"
          title="从配置文件移除该项，回到默认值"
          @click="emit('clear', 'scrcpy.max_fps')"
        />
      </template>
      <div class="mirror-control">
        <AppTabs
          :model-value="String(numeric('scrcpy.max_fps') ?? 0)"
          :items="fpsOptions.map((option) => ({ key: String(option.value), label: option.label }))"
          variant="segmented"
          aria-label="镜像帧率"
          @update:model-value="applyFps(Number($event))"
        />
        <Notice v-if="fpsOverkill !== null" severity="warning" variant="compact" class="fps-warning">
          本机约 {{ fpsOverkill }}Hz：0 会按设备刷新率推流，建议改成 {{ fpsOverkill }}。
        </Notice>
      </div>
    </PrefRow>

    <PrefRow label="视频码率" hint="越高越清晰，带宽占用越大；默认 10 Mbps。">
      <template #meta>
        <StatusTag
          v-if="sourceOf('scrcpy.video_bit_rate') !== 'default'"
          :tone="sourceMeta('scrcpy.video_bit_rate').tone"
          :title="sourceTitle('scrcpy.video_bit_rate')"
        >
          {{ sourceMeta('scrcpy.video_bit_rate').label }}
        </StatusTag>
        <el-button
          v-if="sourceOf('scrcpy.video_bit_rate') === 'file'"
          size="small"
          text
          :icon="RefreshLeft"
          title="从配置文件移除该项，回到默认值"
          @click="emit('clear', 'scrcpy.video_bit_rate')"
        />
      </template>
      <div class="mirror-control">
        <div class="mirror-control-line">
          <el-input-number
            :model-value="bitrateMbps"
            size="small"
            :min="limitOf('scrcpy.video_bit_rate', 'min', 1_000_000) / 1_000_000"
            :max="limitOf('scrcpy.video_bit_rate', 'max', 32_000_000) / 1_000_000"
            :step="1"
            controls-position="right"
            :disabled="disabled"
            aria-label="视频码率"
            @update:model-value="updateBitrate"
          />
          <span class="settings-unit">Mbps</span>
        </div>
        <div v-if="hasDefault('scrcpy.video_bit_rate')" class="setting-default">
          默认：{{ defaultLabel('scrcpy.video_bit_rate') }}
        </div>
      </div>
    </PrefRow>

    <PrefRow label="裁剪区域" hint="格式为 宽:高:x:y；留空不裁剪。">
      <template #meta>
        <StatusTag
          v-if="sourceOf('scrcpy.crop') !== 'default'"
          :tone="sourceMeta('scrcpy.crop').tone"
          :title="sourceTitle('scrcpy.crop')"
        >
          {{ sourceMeta('scrcpy.crop').label }}
        </StatusTag>
        <el-button
          v-if="sourceOf('scrcpy.crop') === 'file'"
          size="small"
          text
          :icon="RefreshLeft"
          title="从配置文件移除该项，回到默认值"
          @click="emit('clear', 'scrcpy.crop')"
        />
      </template>
      <el-input
        :model-value="cropValue()"
        size="small"
        clearable
        placeholder="默认：不裁剪"
        class="code-text"
        :disabled="disabled"
        aria-label="裁剪区域"
        @update:model-value="emit('change', 'scrcpy.crop', $event)"
      />
    </PrefRow>
  </SettingsSection>
</template>

<style scoped>
.preset-pills {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-wrap: wrap;
}

.preset-pill {
  height: 24px;
  padding: 0 9px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: transparent;
  color: var(--muted);
  font-size: 11.5px;
  white-space: nowrap;
  cursor: pointer;
}

.preset-pill:hover {
  border-color: var(--accent);
  color: var(--ink);
}

.preset-pill.active {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 600;
}

.preset-pill:disabled {
  cursor: not-allowed;
  opacity: 0.65;
}

.mirror-control {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 3px;
  width: 100%;
  min-width: 0;
}

.mirror-control-line {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.mirror-control-line :deep(.el-input-number) {
  flex: 1;
  min-width: 0;
}

/* 帧率分段选择在 280px 控件列里右对齐，与原型一致 */
.mirror-control :deep(.app-tabs) {
  align-self: flex-end;
}

.fps-warning {
  margin-top: 4px;
}

.setting-default {
  color: var(--muted-2);
  font-size: 10.5px;
  line-height: 1.4;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
</style>