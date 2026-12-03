<script setup lang="ts">
// 设置 → 镜像与性能：画质预设/帧率（MirrorConfigCard）、触控与同步本地开关、
// 录制与采集参数。镜像头「显示」菜单与本页开关共用同一组 localStorage key。
import { usePersistentFlag } from '@/composables/usePersistentFlag'
import {
  DISPLAY_PREF_DEFAULTS,
  DISPLAY_PREF_KEYS,
  SCRIPT_EFFECT_DEFAULT,
  SCRIPT_EFFECT_PREF_KEY,
} from '@/features/mirror/lib/displayPrefs'
import Notice from '@/components/Notice.vue'

import MirrorConfigCard from '../MirrorConfigCard.vue'
import PrefRow from '../PrefRow.vue'
import SettingField from '../SettingField.vue'
import SettingsSection from '../SettingsSection.vue'
import { DISPLAY_SWITCHES, type DisplaySwitchId } from '../lib/displaySwitches'
import { useSettingsDraftContext } from '../useSettingsDraft'

const {
  values,
  sources,
  schemaByKey,
  entriesFor,
  sourceOf,
  configFile,
  setValue,
  deleteOverride,
  clearKey,
  scrcpyVersion,
} = useSettingsDraftContext()

// 每个开关在 setup 顶层显式创建，key/默认值都来自 displayPrefs（与镜像头共用）。
const prefFlags: Record<DisplaySwitchId, ReturnType<typeof usePersistentFlag>> = {
  touchPosition: usePersistentFlag(DISPLAY_PREF_KEYS.touchPosition, DISPLAY_PREF_DEFAULTS.touchPosition),
  touchRipple: usePersistentFlag(DISPLAY_PREF_KEYS.touchRipple, DISPLAY_PREF_DEFAULTS.touchRipple),
  swipeEffect: usePersistentFlag(DISPLAY_PREF_KEYS.swipeEffect, DISPLAY_PREF_DEFAULTS.swipeEffect),
  touchEffect: usePersistentFlag(DISPLAY_PREF_KEYS.touchEffect, DISPLAY_PREF_DEFAULTS.touchEffect),
  scriptEffect: usePersistentFlag(SCRIPT_EFFECT_PREF_KEY, SCRIPT_EFFECT_DEFAULT),
}

function flagOf(id: DisplaySwitchId): boolean {
  return prefFlags[id].value
}

function setFlag(id: DisplaySwitchId, value: boolean): void {
  prefFlags[id].value = value
}
</script>

<template>
  <div class="settings-pane">
    <Notice severity="info" class="mirror-banner">
      <span>分辨率与帧率修改后需要重新镜像才会生效。</span>
      <template #actions>
        <RouterLink class="settings-inline-link" to="/console">前往控制台</RouterLink>
      </template>
    </Notice>

    <MirrorConfigCard
      :values="values"
      :sources="sources"
      :schema="schemaByKey"
      :server-version="scrcpyVersion"
      @change="setValue"
      @clear="clearKey"
    />

    <SettingsSection
      title="触控与同步"
      desc="操作反馈与设备状态同步；与镜像头「显示」菜单同一组开关，即时生效、不写后端配置。"
    >
      <PrefRow
        v-for="def in DISPLAY_SWITCHES"
        :key="def.id"
        :label="def.label"
        :hint="def.hint"
      >
        <el-switch
          :model-value="flagOf(def.id)"
          size="small"
          :aria-label="def.label"
          @update:model-value="setFlag(def.id, $event)"
        />
      </PrefRow>
    </SettingsSection>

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
      desc="logcat 进入运行产物；网络抓包只记录域名，并可在失败节点保存证据。"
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

<style scoped>
/* 原型里是「左侧一句说明 + 右侧操作」的单行信息条 */
.mirror-banner :deep(.app-notice-body) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
}

.mirror-banner :deep(.app-notice-actions) {
  margin-top: 0;
  flex: none;
}
</style>