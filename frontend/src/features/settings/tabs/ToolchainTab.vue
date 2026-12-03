<script setup lang="ts">
// 设置 → 工具链：ADB / uiautomator2 / scrcpy-server 状态与路径配置。
// 原型里的「浏览」「重装」「adb server 端口」没有对应后端能力，未做（见交付说明）。
import { useHealth } from '@/api/settings'
import StatusTag from '@/components/StatusTag.vue'

import PrefRow from '../PrefRow.vue'
import SettingField from '../SettingField.vue'
import SettingsSection from '../SettingsSection.vue'
import { useSettingsDraftContext } from '../useSettingsDraft'

const healthQuery = useHealth()
const health = healthQuery.data

const { values, entriesFor, sourceOf, configFile, setValue, deleteOverride, scrcpyVersion, scrcpyJar, scrcpyStatus } =
  useSettingsDraftContext()

const backendHost = typeof window === 'undefined' ? '—' : window.location.host
</script>

<template>
  <div class="settings-pane">
    <SettingsSection title="组件状态" desc="打开设置时探测；点「重新探测」重新读取 adb 版本与在线设备。">
      <template #actions>
        <el-button size="small" :loading="healthQuery.isFetching.value" @click="healthQuery.refetch()">
          重新探测
        </el-button>
      </template>

      <PrefRow label="ADB" hint="设备连接与命令下发；未检测到时可在下方填绝对路径。">
        <div class="tool-status">
          <StatusTag :tone="health?.adb?.version ? 'green' : health ? 'amber' : 'gray'">
            {{ health?.adb?.version ? '正常' : health ? '待检查' : '未知' }}
          </StatusTag>
          <span class="settings-value">{{ health?.adb?.version || '—' }}</span>
          <span class="settings-unit">设备 {{ health?.adb?.devices ?? 0 }}</span>
        </div>
      </PrefRow>

      <PrefRow label="uiautomator2" hint="层级树、元素定位与文本输入依赖该驱动；设备端服务缺失时首次操作会提示。">
        <div class="tool-status">
          <StatusTag :tone="health?.status === 'ok' ? 'green' : health ? 'amber' : 'gray'">
            {{ health?.status === 'ok' ? '可用' : health ? '降级' : '未知' }}
          </StatusTag>
          <span class="settings-value">U2Driver</span>
        </div>
      </PrefRow>

      <PrefRow label="scrcpy-server" hint="镜像与录制服务；版本随应用锁定，启动前做 SHA256 校验。">
        <div class="tool-status">
          <StatusTag :tone="scrcpyStatus.tone">{{ scrcpyStatus.label }}</StatusTag>
          <span class="settings-value">{{ scrcpyVersion }}</span>
        </div>
      </PrefRow>
    </SettingsSection>

    <SettingsSection title="组件路径" desc="随应用分发，通常不需要修改；替换后会立即校验版本。">
      <SettingField
        v-for="entry in [...entriesFor('adb'), ...entriesFor('scrcpyJar')]"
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

    <SettingsSection title="端口" desc="与设备、后端通信使用的本地端口。">
      <PrefRow label="后端端口" hint="Web 界面与 API 共用；与前端同源，通常无需修改。">
        <el-input :model-value="backendHost" readonly size="small" class="code-text" aria-label="后端端口" />
      </PrefRow>
    </SettingsSection>
  </div>
</template>

<style scoped>
.tool-status {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  min-width: 0;
  width: 100%;
}

.tool-status .settings-value {
  flex: 1;
}
</style>