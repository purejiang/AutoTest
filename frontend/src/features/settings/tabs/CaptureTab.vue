<script setup lang="ts">
// 设置 → 录制与采集：录制参数（v0.5.0 从「镜像与性能」拆出）与运行采集参数。
import SettingField from '../SettingField.vue'
import SettingsSection from '../SettingsSection.vue'
import { useSettingsDraftContext } from '../useSettingsDraft'

const { values, entriesFor, sourceOf, configFile, setValue, deleteOverride } =
  useSettingsDraftContext()
</script>

<template>
  <div class="settings-pane">
    <SettingsSection title="录制" desc="影响新的网页镜像录制与录屏；已有录制不受影响。">
      <SettingField
        v-for="entry in entriesFor('recording')"
        :key="entry.key"
        :entry="entry"
        :model-value="values[entry.key]"
        :source="sourceOf(entry)"
        :readonly="entry.layer === 'bootstrap'"
        :config-file="configFile"
        @update:model-value="setValue(entry.key, $event)"
        @clear="deleteOverride(entry)"
      />
    </SettingsSection>

    <SettingsSection
      title="采集"
      desc="logcat / 网络抓包 / 设备状态都进入运行产物；设备状态默认开启且只读采样。"
    >
      <SettingField
        v-for="entry in entriesFor('capture')"
        :key="entry.key"
        :entry="entry"
        :model-value="values[entry.key]"
        :source="sourceOf(entry)"
        :readonly="entry.layer === 'bootstrap'"
        :config-file="configFile"
        @update:model-value="setValue(entry.key, $event)"
        @clear="deleteOverride(entry)"
      />
    </SettingsSection>
  </div>
</template>
