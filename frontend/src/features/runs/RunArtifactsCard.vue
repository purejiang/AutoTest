<script setup lang="ts">
import { computed, ref } from 'vue'

import type { Artifact } from '@/types/api'
import { artifactHref, artifactKindMeta, formatBytes } from '@/lib/format'
import ImageViewer from '@/components/ImageViewer.vue'
import StatusTag from '@/components/StatusTag.vue'

const props = defineProps<{ artifacts: Artifact[] }>()

const screenshots = computed(() => props.artifacts.filter((artifact) => artifact.kind === 'screenshot'))
// 可在当前页用蒙版查看的截图（排除没有直链的）。
const previewable = computed(() =>
  screenshots.value
    .map((artifact) => ({ artifact, href: artifactHref(artifact) }))
    .filter((item): item is { artifact: Artifact; href: string } => Boolean(item.href)),
)
const previewUrls = computed(() => previewable.value.map((item) => item.href))
const previewIndex = ref<number | null>(null)
const videos = computed(() =>
  props.artifacts.filter((artifact) => artifact.kind === 'video' || artifact.kind === 'screenrecord'),
)
const logs = computed(() =>
  props.artifacts.filter((artifact) => ['logcat', 'hierarchy', 'network'].includes(artifact.kind)),
)
const others = computed(() =>
  props.artifacts.filter(
    (artifact) =>
      !screenshots.value.includes(artifact) &&
      !videos.value.includes(artifact) &&
      !logs.value.includes(artifact),
  ),
)

function nameOf(artifact: Artifact): string {
  return artifact.name || artifact.path.split(/[\\/]/).pop() || String(artifact.id)
}

function hrefOf(artifact: Artifact): string | null {
  return artifactHref(artifact)
}

/** 点缩略图在当前页打开蒙版查看（不跳新页面）。 */
function openPreview(artifact: Artifact): void {
  const index = previewable.value.findIndex((item) => item.artifact.id === artifact.id)
  if (index >= 0) previewIndex.value = index
}
</script>

<template>
  <div>
    <el-empty v-if="artifacts.length === 0" description="暂无产物" :image-size="48" />
    <div v-else class="stack" style="gap: 10px">
      <div v-if="screenshots.length > 0">
        <div class="hint">截图（{{ screenshots.length }}）</div>
        <div class="artifact-grid" style="margin-top: 6px">
          <div v-for="artifact in screenshots" :key="artifact.id" class="artifact-card">
            <button
              v-if="hrefOf(artifact)"
              type="button"
              class="artifact-thumb artifact-thumb-button"
              :title="`查看大图：${nameOf(artifact)}`"
              @click="openPreview(artifact)"
            >
              <img :src="hrefOf(artifact) ?? undefined" :alt="nameOf(artifact)" loading="lazy" />
            </button>
            <div v-else class="artifact-thumb">无直链</div>
            <div class="artifact-name" :title="artifact.path">{{ nameOf(artifact) }}</div>
          </div>
        </div>
      </div>

      <div
        v-for="group in [
          { key: 'video', label: '视频 / 录屏', items: videos },
          { key: 'log', label: '日志 / 层级 / 域名', items: logs },
          { key: 'other', label: '其他', items: others },
        ]"
        :key="group.key"
      >
        <template v-if="group.items.length > 0">
          <div class="hint">{{ group.label }}（{{ group.items.length }}）</div>
          <div v-for="artifact in group.items" :key="artifact.id" class="artifact-row">
            <StatusTag :tone="artifactKindMeta(artifact.kind).tone">{{
              artifactKindMeta(artifact.kind).label
            }}</StatusTag>
            <span class="name" :title="artifact.path">{{ nameOf(artifact) }}</span>
            <span class="size">{{ formatBytes(artifact.size) }}</span>
            <a v-if="hrefOf(artifact)" :href="hrefOf(artifact) ?? undefined" target="_blank" rel="noreferrer"
              >查看</a
            >
            <span v-else class="muted small">无直链</span>
          </div>
        </template>
      </div>
    </div>

    <ImageViewer
      v-if="previewIndex !== null"
      :urls="previewUrls"
      :initial-index="previewIndex"
      @close="previewIndex = null"
    />
  </div>
</template>

<style scoped>
.artifact-thumb-button {
  padding: 0;
  cursor: zoom-in;
}

.artifact-thumb-button:hover {
  border-color: var(--accent);
}
</style>
