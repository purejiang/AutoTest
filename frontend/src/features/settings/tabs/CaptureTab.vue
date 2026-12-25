<script setup lang="ts">
// 设置 → 录制与采集：录制行为、录屏、日志与抓包、设备状态与帧率采样。
// 录制参数 v0.5.0 从「镜像与性能」拆出；内部分为录制/录屏、日志与抓包、设备状态与帧率四个小节。
import SettingField from '../SettingField.vue'
import SettingsSection from '../SettingsSection.vue'
import { useSettingsDraftContext } from '../useSettingsDraft'

const { values, entriesFor, sourceOf, configFile, setValue, deleteOverride } =
  useSettingsDraftContext()
</script>

<template>
  <div class="settings-pane">
    <SettingsSection title="录制" desc="影响新的网页镜像录制与录制转脚本；已有录制不受影响。">
      <SettingField
        v-for="entry in entriesFor('recordingBehavior')"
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

    <SettingsSection title="录屏" desc="录制时在设备端 screenrecord 录屏；影响新的录制。">
      <SettingField
        v-for="entry in entriesFor('recordingVideo')"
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

    <SettingsSection title="日志与抓包" desc="logcat 与网络域名抓包都进入运行产物；关闭总开关时对应入口置灰。">
      <SettingField
        v-for="entry in entriesFor('captureLogNetwork')"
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

    <SettingsSection title="设备状态与帧率" desc="设备状态默认开启且只读采样；采样结果进入运行产物。">
      <SettingField
        v-for="entry in entriesFor('captureDeviceMetrics')"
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
