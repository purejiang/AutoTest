<script setup lang="ts">
// 根组件：图标精灵挂载一次，其余交给路由。
import SignalSprite from '@/components/SignalSprite.vue'
</script>

<template>
  <SignalSprite />
  <RouterView />
</template>
