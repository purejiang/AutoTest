<script setup lang="ts">
// 项目（归属）chip：中性半透灰底 + 文件夹图标。
//
// 为什么不是彩色 tag：颜色在这个界面里是「类型 / 状态」的信号（来源：手动/镜像录制/真机录制；
// 状态：成功/失败/已禁用）。项目是**容器**（脚本属于哪儿），不是分类也不是状态——给它上色，
// 行里所有东西都变成"彩色药丸"，颜色就不再传达信息。容器信息用中性 chrome 表达
// （文件夹图标 + 灰底，读起来像路径前缀），和语义标签一眼区分开。
import SignalIcon from './SignalIcon.vue'

withDefaults(
  defineProps<{
    name: string
    /** tooltip；默认「所属项目：<name>」。 */
    title?: string
  }>(),
  { title: '' },
)
</script>

<template>
  <span class="project-chip" :title="title || `所属项目：${name}`">
    <SignalIcon name="folder" :size="10" />
    <span class="project-chip-name">{{ name }}</span>
  </span>
</template>
