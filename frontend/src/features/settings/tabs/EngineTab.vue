<script setup lang="ts">
// 设置 → 脚本与运行：运行限制（对所有运行生效）与新建脚本默认值（只作初始值）。
import SettingField from '../SettingField.vue'
import SettingsSection from '../SettingsSection.vue'
import { useSettingsDraftContext } from '../useSettingsDraft'

const { values, entriesFor, sourceOf, configFile, setValue, deleteOverride } =
  useSettingsDraftContext()
</script>

<template>
  <div class="settings-pane">
    <SettingsSection
      title="运行限制"
      desc="对所有运行生效：轮询 / 节点超时、单次运行总时长与步骤总预算。"
    >
      <SettingField
        v-for="entry in entriesFor('engineLimits')"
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
      title="新建脚本默认值"
      desc="新建脚本与节点的初始值；已有脚本不受影响。"
    >
      <SettingField
        v-for="entry in entriesFor('scriptDefaults')"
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
