<script setup lang="ts">
// ≤1080 窄窗设备抽屉：复用左列 DeviceColumn（设备/快捷脚本/今日），
// 由镜像头「设备」按钮打开；el-drawer 自带 Esc 关闭与遮罩，关闭后由父级归还焦点。
import type { Device, Script } from '@/types/api'

import DeviceColumn from './DeviceColumn.vue'

withDefaults(
  defineProps<{
    open: boolean
    devices: Device[]
    selectedSerial: string | null
    loading?: boolean
    locked?: boolean
  }>(),
  { loading: false, locked: false },
)

const emit = defineEmits<{
  close: []
  closed: []
  select: [serial: string]
  connect: []
  refresh: []
  runScript: [script: Script]
  openScripts: []
  disconnect: [device: Device]
}>()
</script>

<template>
  <el-drawer
    :model-value="open"
    direction="ltr"
    size="276px"
    :with-header="false"
    append-to-body
    class="console-dev-drawer"
    @update:model-value="!$event && emit('close')"
    @closed="emit('closed')"
  >
    <DeviceColumn
      closable
      :devices="devices"
      :selected-serial="selectedSerial"
      :loading="loading"
      :locked="locked"
      @select="emit('select', $event)"
      @connect="emit('connect')"
      @refresh="emit('refresh')"
      @run-script="emit('runScript', $event)"
      @open-scripts="emit('openScripts')"
      @disconnect="emit('disconnect', $event)"
      @close="emit('close')"
    />
  </el-drawer>
</template>