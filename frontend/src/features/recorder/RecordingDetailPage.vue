<script setup lang="ts">
// /recorder/:id：深链直达某条录制，复用 /recorder 的 master-detail 布局；
// 录制中/暂停中时 RecorderMasterDetail 会自动切换为全屏会话态。
import { computed } from 'vue'
import { useRoute } from 'vue-router'

import RecorderMasterDetail from './RecorderMasterDetail.vue'

const route = useRoute()
const id = computed(() => String(route.params.id ?? ''))
</script>

<template>
  <RecorderMasterDetail :recording-id="id" />
</template>
