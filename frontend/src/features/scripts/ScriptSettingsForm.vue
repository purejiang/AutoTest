<script setup lang="ts">
import { computed, ref } from 'vue'

import { useSettings } from '@/api/settings'
import type { ScriptData, ScriptSettings } from '@/types/api'
import {
  declaredVariables,
  findUnresolvedReferences,
  findVariableCycle,
} from '@/lib/scriptVars'

import NumberField from '@/components/NumberField.vue'
import ParamField from '@/components/ParamField.vue'
import EditorSection from './EditorSection.vue'
import BoundarySettingsSection from './BoundarySettingsSection.vue'
import FailureFlowNote from './FailureFlowNote.vue'
import FailurePolicyField from './FailurePolicyField.vue'
import RetryField, { type RetryTestIds } from './RetryField.vue'
import { describeFailureFlow } from './lib/failure'
import { normalizeBoundary } from './lib/boundary'
import { FAILURE_ACTION_OPTIONS } from './lib/options'
import HelpTip from '@/components/HelpTip.vue'
import Notice from '@/components/Notice.vue'
import KeyValueEditor from './KeyValueEditor.vue'
import { normalizeTriState, RERUN_SAFETY_OPTIONS, resolveTriState } from './nodeDefaults'

const props = withDefaults(
  defineProps<{
    data: ScriptData
    /** 根变量：脚本变量默认值可用 {{root.xxx}} 引用。 */
    rootVariables?: Record<string, string>
  }>(),
  { rootVariables: () => ({}) },
)
const emit = defineEmits<{ change: [data: ScriptData] }>()

// 抽屉里的分区：默认只展开高频的几组，采集 / 新建节点默认 / 备注收起，减少滚动距离。
type SectionKey = 'vars' | 'exec' | 'fail' | 'boundary' | 'capture' | 'defaults' | 'notes'
const open = ref<Record<SectionKey, boolean>>({
  vars: true,
  exec: true,
  fail: true,
  boundary: true,
  capture: false,
  defaults: false,
  notes: false,
})

const variableCount = computed(() => Object.keys(props.data.variables ?? {}).length)

/** 原来铺在表单里的长说明，收进标题旁 HelpTip；表单里只留一句必须知道的规则。 */
const varsHelp = [
  '脚本变量是本次运行的固定参数表：节点只能引用这里声明的变量。',
  '值可以用 {{root.xxx}} 引用根变量（建议根变量加 root. 前缀，避免与脚本变量同名）。',
  '本脚本作为子脚本被调用时看不到根变量；需要父脚本在「变量覆盖」里显式映射。',
  '勾选「必填」的参数在开始运行前校验：解析后为空或纯空白会被直接拦截，不会等到执行到节点。',
].join('\n')

const scopeHelp =
  '这些默认值只作用于本脚本的节点；作为子脚本被调用时，子脚本内部仍用子脚本自己的设置，不会继承这里的默认。'

const eachStepHelp =
  '调试用：每次动作后拍一张并自动圈出点击位置，挂到该节点证据里。每步多一次 screencap（真机约 0.2~0.4s），长脚本会明显变慢。'

const boundaryHelp = [
  '运行边界是运行级安全策略：取根脚本配置，贯穿整次运行（含所有子脚本）。',
  'off：不检测，行为与旧脚本完全一致；strict：前台离开允许包立即终止；',
  'auto：只按这里显式声明的规则处理弹窗，处理不了或未命中规则即终止，绝不自动猜测点击。',
  '规则只对 dump_hierarchy 可见的原生界面生效；纯 GL/Canvas 弹窗仍需脚本节点处理。',
].join('\n')

const settings = computed(() => props.data.settings)
const boundarySettings = computed(() => normalizeBoundary(settings.value.boundary))

const SCRIPT_RETRY_TEST_IDS: RetryTestIds = { switch: 'script-retry' }

const scriptVariables = computed<Record<string, string>>(() =>
  declaredVariables(props.data.variables),
)
const variableIssues = computed(() => {
  const cycle = findVariableCycle(scriptVariables.value)
  const rootSameName =
    cycle && cycle.length >= 2 && cycle[0] === cycle[1] && cycle[0] in props.rootVariables
  return {
    cycle,
    unresolved: findUnresolvedReferences(scriptVariables.value, props.rootVariables),
    cycleHint: rootSameName
      ? `根变量「${cycle[0]}」与脚本变量同名，建议给根变量加 root. 前缀换名。`
      : '',
  }
})

/** 值输入框可引用：根变量 + 本脚本其他变量（KeyValueEditor 会去掉当前 key）。 */
function variableSources(): Record<string, string> {
  return { ...props.rootVariables, ...scriptVariables.value }
}

// 采集类开关受全局能力约束：设置里没开，脚本里不允许开（开关置灰）。
const settingsQuery = useSettings()
const effective = computed<Record<string, unknown>>(
  () => (settingsQuery.data.value?.effective ?? {}) as Record<string, unknown>,
)
const logcatGlobal = computed(() => effective.value['capture.logcat_auto_attach'] === true)
const networkModeAvailable = computed(() => (effective.value['capture.network.mode'] ?? 'domain') === 'domain')
const networkGlobal = computed(() => networkModeAvailable.value && effective.value['capture.network.enabled'] === true)
const deviceStateGlobal = computed(() => effective.value['capture.device_state.enabled'] !== false)
const screenshotOnFailGlobal = computed(() => effective.value['engine.screenshot_on_fail'] !== false)
const screenshotEachStepGlobal = computed(() => effective.value['engine.screenshot_each_step'] === true)
const logcatEffective = computed(() => resolveTriState(settings.value.logcat, logcatGlobal.value))
const networkEffective = computed(
  () => networkModeAvailable.value && resolveTriState(settings.value.network_capture, networkGlobal.value),
)
const deviceStateEffective = computed(() => resolveTriState(settings.value.device_state, deviceStateGlobal.value))
const screenshotOnFailEffective = computed(() =>
  resolveTriState(settings.value.screenshot_on_fail, screenshotOnFailGlobal.value),
)
const screenshotEachStepEffective = computed(() =>
  resolveTriState(settings.value.screenshot_each_step, screenshotEachStepGlobal.value),
)

function isFollow(value: unknown): boolean {
  return normalizeTriState(value) === 'follow'
}

const flow = computed(() =>
  describeFailureFlow({
    retry: settings.value.retry,
    retryInherited: false,
    onFail: settings.value.on_fail,
    onFailInherited: false,
    screenshot: resolveTriState(settings.value.screenshot_on_fail, screenshotOnFailGlobal.value),
  }),
)

function patchData(partial: Partial<ScriptData>): void {
  emit('change', { ...props.data, ...partial })
}

function patchSettings(partial: Partial<ScriptSettings>): void {
  emit('change', { ...props.data, settings: { ...props.data.settings, ...partial } })
}

/** 变量名和必填名单必须一次更新，避免两次 patch 互相覆盖。 */
function applyVariables(value: Record<string, string>, requiredKeys: string[]): void {
  patchData({ variables: value, required_variables: requiredKeys })
}

</script>

<template>
  <el-form class="script-settings-form" label-position="top" size="small" @submit.prevent>
    <!-- 变量：抽屉里最主要的一组，默认展开 -->
    <EditorSection
      title="变量"
      :help="varsHelp"
      :count="`${variableCount} 个`"
      collapsible
      :open="open.vars"
      @update:open="open.vars = $event"
    >
      <el-form-item label="脚本变量" class="full">
        <div class="script-vars-field">
          <KeyValueEditor
            :value="data.variables"
            :required-keys="data.required_variables ?? []"
            variable-picker
            :variable-sources="variableSources"
            source-label="根变量 / 脚本变量"
            empty-hint="暂无变量"
            @change="applyVariables"
          />
          <Notice
            v-if="variableIssues.cycle"
            severity="danger"
            variant="compact"
            title="变量循环引用"
          >
            {{ variableIssues.cycle.join(' → ') }}：变量值不能引用自己。
            <div v-if="variableIssues.cycleHint" class="hint">{{ variableIssues.cycleHint }}</div>
          </Notice>
          <Notice
            v-else-if="variableIssues.unresolved.length > 0"
            severity="warning"
            variant="compact"
            title="引用了不存在的变量"
          >
            <span v-for="item in variableIssues.unresolved" :key="`${item.name}-${item.ref}`">
              {{ item.name }} → {{ item.ref }}
            </span>
            。请先在控制台「根变量」里补充，或修正变量值。
          </Notice>
        </div>
      </el-form-item>

    </EditorSection>

    <!-- 执行默认值：三个数字，窄抽屉也保持两列 -->
    <EditorSection
      title="执行默认值"
      :help="scopeHelp"
      collapsible
      :open="open.exec"
      @update:open="open.exec = $event"
    >
      <div class="form-grid form-grid--dense">
        <NumberField
          label="默认节点超时 (ms)"
          :model-value="settings.default_timeout_ms"
          :min="100"
          :max="600000"
          :empty-value="8000"
          @update:model-value="patchSettings({ default_timeout_ms: $event ?? 8000 })"
        />
        <NumberField
          label="默认执行前停顿 (ms)"
          :model-value="settings.default_delay_before_ms"
          :min="0"
          :max="600000"
          :step="100"
          :empty-value="0"
          @update:model-value="patchSettings({ default_delay_before_ms: $event ?? 0 })"
        />
        <NumberField
          label="默认执行后停顿 (ms)"
          :model-value="settings.default_delay_after_ms"
          :min="0"
          :max="600000"
          :step="100"
          :empty-value="0"
          @update:model-value="patchSettings({ default_delay_after_ms: $event ?? 0 })"
        />
      </div>

    </EditorSection>

    <!-- 失败处理默认值 -->
    <EditorSection
      title="失败处理默认值"
      collapsible
      :open="open.fail"
      @update:open="open.fail = $event"
    >
      <FailureFlowNote :summary="flow.summary" />
      <div class="form-grid">
        <RetryField
          class="full"
          mode="script"
          :value="settings.retry"
          :test-ids="SCRIPT_RETRY_TEST_IDS"
          @update:value="patchSettings({ retry: $event })"
        />
        <FailurePolicyField
          class="full"
          :value="{ action: settings.on_fail }"
          :default-action="settings.on_fail"
          @update:value="
            patchSettings({ on_fail: ($event?.action ?? 'abort') as 'abort' | 'continue' })
          "
        />
        <ParamField label="失败时自动截图" hint="节点自身关闭失败截图的节点仍不截图。" full>
          <div class="capture-field">
            <span class="tri-switch-row">
              <el-switch
                data-test="script-screenshot"
                :model-value="screenshotOnFailEffective"
                size="small"
                aria-label="失败时自动截图"
                @update:model-value="patchSettings({ screenshot_on_fail: $event ? 'on' : 'off' })"
              />
              <span v-if="isFollow(settings.screenshot_on_fail)" class="default-tag" data-test="script-screenshot-default">系统默认</span>
              <button
                v-else
                type="button"
                class="restore-default"
                data-test="script-screenshot-restore"
                @click="patchSettings({ screenshot_on_fail: 'follow' })"
              >
                恢复默认
              </button>
            </span>
          </div>
        </ParamField>
        <ParamField label="每个节点执行后截图" :help="eachStepHelp" full>
          <div class="capture-field">
            <span class="tri-switch-row">
              <el-switch
                data-test="script-screenshot-each-step"
                :model-value="screenshotEachStepEffective"
                size="small"
                aria-label="是否每个节点执行后截图"
                @update:model-value="patchSettings({ screenshot_each_step: $event ? 'on' : 'off' })"
              />
              <span
                v-if="isFollow(settings.screenshot_each_step)"
                class="default-tag"
                data-test="script-screenshot-each-step-default"
              >
                系统默认
              </span>
              <button
                v-else
                type="button"
                class="restore-default"
                data-test="script-screenshot-each-step-restore"
                @click="patchSettings({ screenshot_each_step: 'follow' })"
              >
                恢复默认
              </button>
            </span>
          </div>
        </ParamField>
      </div>
    </EditorSection>

    <!-- 运行边界：显式弹窗规则与前台范围 -->
    <EditorSection
      title="运行边界"
      :help="boundaryHelp"
      :count="`${boundarySettings.rules.length} 条规则`"
      collapsible
      :open="open.boundary"
      @update:open="open.boundary = $event"
    >
      <BoundarySettingsSection
        :model-value="boundarySettings"
        @update:model-value="patchSettings({ boundary: $event })"
      />
    </EditorSection>

    <!-- 采集：低频，默认收起 -->
    <EditorSection
      title="采集"
      collapsible
      :open="open.capture"
      @update:open="open.capture = $event"
    >
      <template #actions>
        <span class="hint">logcat / 抓包 / 设备状态</span>
      </template>
      <div class="form-grid">
        <el-form-item label="运行采集 logcat">
          <div class="capture-field">
            <span class="tri-switch-row">
              <el-switch
                data-test="capture-logcat"
                :model-value="logcatEffective"
                size="small"
                aria-label="运行采集 logcat"
                @update:model-value="patchSettings({ logcat: $event ? 'on' : 'off' })"
              />
              <span v-if="isFollow(settings.logcat)" class="default-tag" data-test="capture-logcat-default">系统默认</span>
              <button
                v-else
                type="button"
                class="restore-default"
                data-test="capture-logcat-restore"
                @click="patchSettings({ logcat: 'follow' })"
              >
                恢复默认
              </button>
            </span>
            <span class="hint">{{ logcatEffective ? '本次运行把 logcat 收进产物' : '本次运行不采集 logcat' }}</span>
          </div>
        </el-form-item>
        <el-form-item>
          <template #label>
            Logcat 范围
            <HelpTip
              text="app 范围按运行时 PID 过滤；App 重启或 PID 变化会自动重新解析；日志行按 PID 保留，堆栈续行跟随上一条。"
            />
          </template>
          <div class="capture-field">
            <el-select
              data-test="capture-logcat-scope"
              :model-value="settings.logcat_scope"
              :disabled="!logcatEffective"
              size="small"
              style="width: 100%"
              @update:model-value="patchSettings({ logcat_scope: $event as 'device' | 'app' })"
            >
              <el-option value="device" label="整台设备（默认）" />
              <el-option value="app" label="仅脚本涉及的应用（按 PID 过滤）" />
            </el-select>
          </div>
        </el-form-item>
        <el-form-item v-if="settings.logcat_scope === 'app'" label="应用包名（可选）">
          <div class="capture-field">
            <el-input
              :model-value="settings.logcat_package"
              :disabled="!logcatEffective"
              size="small"
              placeholder="例如 com.example.app"
              @update:model-value="patchSettings({ logcat_package: $event })"
            />
            <span class="hint">留空从 app 节点推断；多个 app 节点会合并监听，没有包名时回退整机。</span>
          </div>
        </el-form-item>
        <el-form-item label="抓取域名（本次运行）">
          <div class="capture-field">
            <span class="tri-switch-row">
              <el-switch
                data-test="capture-network"
                :model-value="networkEffective"
                :disabled="!networkModeAvailable"
                size="small"
                aria-label="抓取域名"
                @update:model-value="patchSettings({ network_capture: $event ? 'on' : 'off' })"
              />
              <span v-if="isFollow(settings.network_capture)" class="default-tag" data-test="capture-network-default">系统默认</span>
              <button
                v-else
                type="button"
                class="restore-default"
                data-test="capture-network-restore"
                @click="patchSettings({ network_capture: 'follow' })"
              >
                恢复默认
              </button>
            </span>
            <span v-if="!networkModeAvailable" class="hint">当前抓包模式非 domain，网络抓包不可用</span>
            <span v-else class="hint">{{ networkEffective ? '只记录 host/port，不含 Header 与正文' : '本次运行不抓域名' }}</span>
          </div>
        </el-form-item>
        <el-form-item label="设备状态采样（内存/电量/温度）">
          <div class="capture-field">
            <span class="tri-switch-row">
              <el-switch
                data-test="capture-device-state"
                :model-value="deviceStateEffective"
                size="small"
                aria-label="是否采样设备状态"
                @update:model-value="patchSettings({ device_state: $event ? 'on' : 'off' })"
              />
              <span v-if="isFollow(settings.device_state)" class="default-tag" data-test="capture-device-state-default">系统默认</span>
              <button
                v-else
                type="button"
                class="restore-default"
                data-test="capture-device-state-restore"
                @click="patchSettings({ device_state: 'follow' })"
              >
                恢复默认
              </button>
            </span>
            <span class="hint">{{ deviceStateEffective ? '本次运行采样应用内存、网络、电量与温度（存储仅开始采一次）' : '本次运行不采样设备状态' }}</span>
          </div>
        </el-form-item>
      </div>

    </EditorSection>

    <!-- 新建节点默认：低频，默认收起 -->
    <EditorSection
      title="新建节点默认"
      help="只影响之后新增的节点；已有节点保持自己的值。"
      collapsible
      :open="open.defaults"
      @update:open="open.defaults = $event"
    >
      <div class="form-grid">
        <el-form-item class="full">
          <template #label>
            新建节点默认重跑安全性
            <HelpTip text="safe 可安全重跑；stateful 依赖运行状态；destructive 会清数据，恢复时必须确认。" />
          </template>
          <el-select
            :model-value="settings.default_rerun_safety"
            style="width: 100%"
            @update:model-value="
              patchSettings({ default_rerun_safety: $event as 'safe' | 'stateful' | 'destructive' })
            "
          >
            <el-option
              v-for="option in RERUN_SAFETY_OPTIONS"
              :key="option.value"
              :value="option.value"
              :label="option.label"
            />
          </el-select>
        </el-form-item>
      </div>

    </EditorSection>

    <!-- 备注：低频，默认收起 -->
    <EditorSection
      title="备注"
      collapsible
      :open="open.notes"
      @update:open="open.notes = $event"
    >
      <template #actions>
        <span v-if="!open.notes" class="hint notes-preview">{{ data.notes || '无备注' }}</span>
      </template>
      <el-form-item class="full">
        <el-input
          :model-value="data.notes"
          type="textarea"
          :rows="3"
          autosize
          placeholder="可选"
          @update:model-value="patchData({ notes: $event })"
        />
      </el-form-item>

    </EditorSection>
  </el-form>
</template>

<style scoped>
.script-settings-form {
  container-type: inline-size;
}

/* 抽屉窄（桌面 520px）时字段单列；数字类紧凑组仍保持两列。 */
@container (max-width: 639px) {
  .form-grid {
    grid-template-columns: 1fr;
  }

  .form-grid--dense {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.notes-preview {
  max-width: 55%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.capture-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
  width: 100%;
  min-width: 0;
}

.capture-field .hint {
  line-height: 1.5;
}

.capture-field a {
  color: var(--accent);
  text-decoration: none;
}

.capture-field a:hover {
  text-decoration: underline;
}

.tri-switch-row {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.default-tag {
  padding: 0 5px;
  border-radius: var(--r-xs);
  background: var(--chip-neutral-bg);
  color: var(--muted);
  font-size: 11px;
  line-height: 18px;
}

.restore-default {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--accent);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}

.restore-default:hover {
  text-decoration: underline;
}

.script-vars-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  width: 100%;
  min-width: 0;
}

.script-vars-hint {
  line-height: 1.5;
}
</style>
