<script setup lang="ts">
import { computed, ref } from 'vue'

import { useSettings } from '@/api/settings'
import type { ScriptData, ScriptSettings } from '@/types/api'
import { numberOrNull } from '@/lib/format'
import {
  declaredVariables,
  findUnresolvedReferences,
  findVariableCycle,
} from '@/lib/scriptVars'

import { describeFailureFlow } from './lib/failure'
import { editRetry, normalizeScriptRetry, scriptRetryOn } from './lib/retry'
import HelpTip from '@/components/HelpTip.vue'
import Notice from '@/components/Notice.vue'
import SignalIcon from '@/components/SignalIcon.vue'
import KeyValueEditor from './KeyValueEditor.vue'
import { RERUN_SAFETY_OPTIONS } from './nodeDefaults'

const props = withDefaults(
  defineProps<{
    data: ScriptData
    /** 根变量：脚本变量默认值可用 {{root.xxx}} 引用。 */
    rootVariables?: Record<string, string>
  }>(),
  { rootVariables: () => ({}) },
)
const emit = defineEmits<{ change: [data: ScriptData] }>()

// 抽屉里的分区：默认只展开高频的三组，采集 / 新建节点默认 / 备注收起，减少滚动距离。
type SectionKey = 'vars' | 'exec' | 'fail' | 'capture' | 'defaults' | 'notes'
const open = ref<Record<SectionKey, boolean>>({
  vars: true,
  exec: true,
  fail: true,
  capture: false,
  defaults: false,
  notes: false,
})

function toggle(key: SectionKey): void {
  open.value[key] = !open.value[key]
}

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

const settings = computed(() => props.data.settings)
const retryOn = computed(() => scriptRetryOn(settings.value.retry))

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
const logcatAvailable = computed(() => effective.value['capture.logcat_auto_attach'] === true)
const networkAvailable = computed(() => effective.value['capture.network.enabled'] === true)

const flow = computed(() =>
  describeFailureFlow({
    retry: settings.value.retry,
    retryInherited: false,
    onFail: settings.value.on_fail,
    onFailInherited: false,
    screenshot: settings.value.screenshot_on_fail,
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

function toggleScriptRetry(checked: boolean): void {
  patchSettings({ retry: checked ? { count: 1, interval_ms: 1000 } : null })
}

function setRetryCount(value: number | null | undefined): void {
  const next = editRetry('count', numberOrNull(value) ?? 0, settings.value.retry, null)
  patchSettings({ retry: normalizeScriptRetry(next) })
}

function setRetryInterval(value: number | null | undefined): void {
  const next = editRetry('interval_ms', numberOrNull(value) ?? 0, settings.value.retry, null)
  patchSettings({ retry: normalizeScriptRetry(next) })
}
</script>

<template>
  <el-form class="script-settings-form" label-position="top" size="small" @submit.prevent>
    <!-- 变量：抽屉里最主要的一组，默认展开 -->
    <section class="editor-section">
      <div class="editor-section-title">
        <button type="button" class="section-toggle" :aria-expanded="open.vars" @click="toggle('vars')">
          <SignalIcon :name="open.vars ? 'chev-down' : 'chev-right'" :size="12" />
          <span>变量</span>
        </button>
        <HelpTip :text="varsHelp" />
        <span class="spacer" />
        <span class="hint">{{ variableCount }} 个</span>
      </div>
      <div v-show="open.vars">
        <el-form-item label="脚本变量" class="full">
          <div class="script-vars-field">
            <KeyValueEditor
              :value="data.variables"
              :required-keys="data.required_variables ?? []"
              variable-picker
              :variable-sources="variableSources"
              source-label="根变量 / 脚本变量"
              empty-hint="暂无脚本变量；节点/运行参数只能引用这里声明的名字"
              @change="applyVariables"
            />
            <div class="hint script-vars-hint">
              勾选「必填」的参数在开始运行前校验，为空或纯空白会被拦截。
            </div>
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
      </div>
    </section>

    <!-- 执行默认值：三个数字，窄抽屉也保持两列 -->
    <section class="editor-section">
      <div class="editor-section-title">
        <button type="button" class="section-toggle" :aria-expanded="open.exec" @click="toggle('exec')">
          <SignalIcon :name="open.exec ? 'chev-down' : 'chev-right'" :size="12" />
          <span>执行默认值</span>
        </button>
        <HelpTip :text="scopeHelp" />
      </div>
      <div v-show="open.exec">
        <div class="form-grid form-grid--dense">
          <el-form-item label="默认节点超时 (ms)">
            <el-input-number
              :model-value="settings.default_timeout_ms"
              :min="100"
              :max="600000"
              controls-position="right"
              style="width: 100%"
              @update:model-value="patchSettings({ default_timeout_ms: numberOrNull($event) ?? 8000 })"
            />
          </el-form-item>
          <el-form-item label="默认执行前停顿 (ms)">
            <el-input-number
              :model-value="settings.default_delay_before_ms"
              :min="0"
              :max="600000"
              :step="100"
              controls-position="right"
              style="width: 100%"
              @update:model-value="patchSettings({ default_delay_before_ms: numberOrNull($event) ?? 0 })"
            />
          </el-form-item>
          <el-form-item label="默认执行后停顿 (ms)">
            <el-input-number
              :model-value="settings.default_delay_after_ms"
              :min="0"
              :max="600000"
              :step="100"
              controls-position="right"
              style="width: 100%"
              @update:model-value="patchSettings({ default_delay_after_ms: numberOrNull($event) ?? 0 })"
            />
          </el-form-item>
        </div>
      </div>
    </section>

    <!-- 失败处理默认值 -->
    <section class="editor-section">
      <div class="editor-section-title">
        <button type="button" class="section-toggle" :aria-expanded="open.fail" @click="toggle('fail')">
          <SignalIcon :name="open.fail ? 'chev-down' : 'chev-right'" :size="12" />
          <span>失败处理默认值</span>
        </button>
      </div>
      <div v-show="open.fail">
        <div class="failure-flow" role="note" :title="flow.summary">
          <span class="failure-flow-arrow" aria-hidden="true">↳</span>
          <span>{{ flow.summary }}</span>
        </div>
        <div class="form-grid">
          <el-form-item label="默认重试" class="full">
            <div class="retry-row">
              <el-switch
                data-test="script-retry"
                :model-value="retryOn"
                size="small"
                aria-label="启用/关闭脚本默认重试"
                @update:model-value="toggleScriptRetry(Boolean($event))"
              />
              <template v-if="retryOn && settings.retry">
                <el-input-number
                  :model-value="settings.retry.count"
                  :min="0"
                  :max="20"
                  size="small"
                  controls-position="right"
                  style="width: 108px"
                  @update:model-value="setRetryCount"
                >
                  <template #prefix>次数</template>
                </el-input-number>
                <el-input-number
                  :model-value="settings.retry.interval_ms"
                  :min="0"
                  :max="60000"
                  size="small"
                  controls-position="right"
                  style="width: 136px"
                  @update:model-value="setRetryInterval"
                >
                  <template #prefix>间隔</template>
                </el-input-number>
                <span class="hint">节点未单独配置时继承此值</span>
              </template>
              <span v-else class="hint">节点未单独配置时不重试</span>
            </div>
            <div v-if="retryOn" class="hint" style="margin-top: 2px">
              额外次数，1 = 最多 2 次；断言失败不重试。
            </div>
          </el-form-item>
          <el-form-item class="full">
            <template #label>
              默认失败策略（重试用尽后）
              <HelpTip text="跳转是节点级高级动作（需要目标节点）；脚本默认只提供中止/继续。" />
            </template>
            <el-select
              :model-value="settings.on_fail"
              style="width: 100%"
              @update:model-value="patchSettings({ on_fail: $event as 'abort' | 'continue' })"
            >
              <el-option value="abort" label="中止整个运行（abort）" />
              <el-option value="continue" label="继续下一步（continue）" />
            </el-select>
          </el-form-item>
          <el-form-item label="失败时自动截图" class="full">
            <div class="row wrap">
              <el-switch
                data-test="script-screenshot"
                :model-value="settings.screenshot_on_fail"
                size="small"
                aria-label="失败时是否自动截图"
                @update:model-value="patchSettings({ screenshot_on_fail: Boolean($event) })"
              />
              <span class="hint">主开关；节点里还要单独开启才会截图。</span>
            </div>
          </el-form-item>
          <el-form-item class="full">
            <template #label>
              每个节点执行后截图
              <HelpTip :text="eachStepHelp" />
            </template>
            <div class="row wrap">
              <el-switch
                data-test="script-screenshot-each-step"
                :model-value="settings.screenshot_each_step"
                size="small"
                aria-label="是否每个节点执行后截图"
                @update:model-value="patchSettings({ screenshot_each_step: Boolean($event) })"
              />
              <span class="hint">调试用：每步多一次 screencap（约 0.2~0.4s），长脚本会变慢。</span>
            </div>
          </el-form-item>
        </div>
      </div>
    </section>

    <!-- 采集：低频，默认收起 -->
    <section class="editor-section">
      <div class="editor-section-title">
        <button type="button" class="section-toggle" :aria-expanded="open.capture" @click="toggle('capture')">
          <SignalIcon :name="open.capture ? 'chev-down' : 'chev-right'" :size="12" />
          <span>采集</span>
        </button>
        <span class="spacer" />
        <span class="hint">logcat / 抓包</span>
      </div>
      <div v-show="open.capture">
        <div class="form-grid">
          <el-form-item label="运行采集 logcat">
            <div class="capture-field">
              <el-switch
                data-test="capture-logcat"
                :model-value="logcatAvailable && settings.logcat"
                :disabled="!logcatAvailable"
                size="small"
                @update:model-value="patchSettings({ logcat: Boolean($event) })"
              />
              <span v-if="!logcatAvailable" class="hint">
                全局未开启：先到
                <RouterLink to="/settings?tab=execution">设置 → 执行 → 采集</RouterLink>
                打开「允许采集 logcat」
              </span>
              <span v-else class="hint">本次运行把 logcat 收进产物</span>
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
                :model-value="settings.logcat_scope"
                :disabled="!logcatAvailable || !settings.logcat"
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
                :disabled="!logcatAvailable || !settings.logcat"
                size="small"
                placeholder="例如 com.example.app"
                @update:model-value="patchSettings({ logcat_package: $event })"
              />
              <span class="hint">留空从 app 节点推断；多个 app 节点会合并监听，没有包名时回退整机。</span>
            </div>
          </el-form-item>
          <el-form-item label="抓取域名（本次运行）">
            <div class="capture-field">
              <el-switch
                data-test="capture-network"
                :model-value="networkAvailable && settings.network_capture"
                :disabled="!networkAvailable"
                size="small"
                @update:model-value="patchSettings({ network_capture: Boolean($event) })"
              />
              <span v-if="!networkAvailable" class="hint">
                全局未开启：先到
                <RouterLink to="/settings?tab=execution">设置 → 执行 → 采集</RouterLink>
                打开「允许网络域名抓包」
              </span>
              <span v-else class="hint">只记录 host/port，不含 Header 与正文</span>
            </div>
          </el-form-item>
        </div>
      </div>
    </section>

    <!-- 新建节点默认：低频，默认收起 -->
    <section class="editor-section">
      <div class="editor-section-title">
        <button type="button" class="section-toggle" :aria-expanded="open.defaults" @click="toggle('defaults')">
          <SignalIcon :name="open.defaults ? 'chev-down' : 'chev-right'" :size="12" />
          <span>新建节点默认</span>
        </button>
        <HelpTip text="只影响之后新增的节点；已有节点保持自己的值。" />
      </div>
      <div v-show="open.defaults">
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
      </div>
    </section>

    <!-- 备注：低频，默认收起 -->
    <section class="editor-section">
      <div class="editor-section-title">
        <button type="button" class="section-toggle" :aria-expanded="open.notes" @click="toggle('notes')">
          <SignalIcon :name="open.notes ? 'chev-down' : 'chev-right'" :size="12" />
          <span>备注</span>
        </button>
        <span class="spacer" />
        <span v-if="!open.notes" class="hint notes-preview">{{ data.notes || '无备注' }}</span>
      </div>
      <div v-show="open.notes">
        <el-form-item class="full">
          <el-input
            :model-value="data.notes"
            type="textarea"
            :rows="3"
            autosize
            placeholder="脚本用途、前置条件等（可留空）"
            @update:model-value="patchData({ notes: $event })"
          />
        </el-form-item>
      </div>
    </section>
  </el-form>
</template>

<style scoped>
.script-settings-form {
  container-type: inline-size;
}

/* 分区标题里的折叠按钮：外观与节点表单的 .editor-section-title 一致 */
.section-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  letter-spacing: inherit;
  cursor: pointer;
}

.section-toggle:hover {
  color: var(--ink);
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

/* 数字输入右对齐：一眼能看出是数值，不再居中飘着。 */
.script-settings-form :deep(.el-input-number .el-input__inner) {
  text-align: right;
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
