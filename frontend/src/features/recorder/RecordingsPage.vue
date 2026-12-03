<script setup lang="ts">
// /recorder：master-detail 主页面（左侧草稿列表 + 右侧详情）。
// 选中项只在本地保留；/recorder/:id 深链复用同一布局。
import RecorderMasterDetail from './RecorderMasterDetail.vue'
</script>

<template>
  <RecorderMasterDetail />
</template>
