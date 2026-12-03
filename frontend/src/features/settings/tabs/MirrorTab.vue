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
import SignalIcon from '@/components/SignalIcon.vue'

import LocalPrefRow from '../LocalPrefRow.vue'
import MirrorConfigCard from '../MirrorConfigCard.vue'
import SettingField from '../SettingField.vue'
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
    <MirrorConfigCard
      :values="values"
      :sources="sources"
      :schema="schemaByKey"
      :server-version="scrcpyVersion"
      @change="setValue"
      @clear="clearKey"
    />

    <section class="card settings-card">
      <div class="card-head">
        <h2><SignalIcon name="layers" :size="14" /> 触控与同步</h2>
        <span class="card-hint">即时生效 · 仅本机</span>
      </div>
      <div class="card-body">
        <Notice severity="info" variant="compact">
          这些开关只影响本机镜像叠加层的视觉反馈，<strong>即时生效、不写入后端配置</strong>；与镜像头「显示」菜单是同一组开关。
        </Notice>
        <div class="pref-rows">
          <LocalPrefRow
            v-for="def in DISPLAY_SWITCHES"
            :key="def.id"
            :label="def.label"
            :hint="def.hint"
            :model-value="flagOf(def.id)"
            @update:model-value="setFlag(def.id, $event)"
          />
        </div>
      </div>
    </section>

    <section class="card settings-card">
      <div class="card-head">
        <h2><SignalIcon name="record" :size="14" /> 录制</h2>
        <span class="card-hint" title="网页镜像录制与录屏的默认行为；只影响新的录制。">
          定位 · 截图 · 录屏分辨率/码率
        </span>
      </div>
      <div class="card-body settings-rows">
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
      </div>
    </section>

    <section class="card settings-card">
      <div class="card-head">
        <h2><SignalIcon name="terminal" :size="14" /> 采集</h2>
        <span class="card-hint" title="logcat 进入运行产物；网络抓包只记录域名，并可在失败节点保存证据。">
        logcat · 域名抓包 · 失败证据
        </span>
      </div>
      <div class="card-body settings-rows">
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
      </div>
    </section>
  </div>
</template>