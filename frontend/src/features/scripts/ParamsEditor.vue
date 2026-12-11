<script setup lang="ts">
import { computed } from 'vue'

import { useProjects } from '@/api/projects'
import { useScript, useScripts } from '@/api/scripts'
import type { NodeType, Target } from '@/types/api'
import { numberOrNull } from '@/lib/format'
import { bilingual } from '@/lib/labels'
import { collectUsedVariables, parseVariableNames } from '@/lib/scriptVars'

import HelpTip from '@/components/HelpTip.vue'
import Notice from '@/components/Notice.vue'
import VariableField from '@/components/VariableField.vue'

import { groupByProject, type ScriptProjectGroup } from './lib/projects'
import KeyValueEditor from './KeyValueEditor.vue'
import TargetEditor from './TargetEditor.vue'

const props = defineProps<{
  type: NodeType
  params: Record<string, unknown>
}>()

const emit = defineEmits<{ change: [params: Record<string, unknown>] }>()

// 12 类节点 params 的字段差异很大；这里用宽松对象读取，字段级仍由后端 schema 校验。
const p = computed(() => props.params as Record<string, any>)
// 子脚本候选：只列启用的脚本（禁用的后端会拒绝运行），单次上限 500（MAX_LIMIT）；
// 超过时靠 el-select 自带的过滤输入缩小范围。按项目分组，父子脚本通常在同一个项目里。
const scriptsQuery = useScripts({ limit: 500, enabled: 'true' })
const projectsQuery = useProjects()
const projects = computed(() => projectsQuery.data.value ?? [])
const scriptGroups = computed<ScriptProjectGroup[]>(() =>
  groupByProject(scriptsQuery.data.value?.items ?? [], projects.value),
)
const childScriptQuery = useScript(
  computed(() => (props.type === 'sub_script' ? String(p.value.script_id || '') : '')),
)

// 中英文共存统一 `英文（中文）` 格式（lib/labels.ts 的 bilingual）。
const KEY_OPTIONS = [
  ['back', '返回'],
  ['home', '主页'],
  ['recents', '最近任务'],
  ['enter', '回车'],
  ['delete', '删除'],
  ['volume_up', '音量 +'],
  ['volume_down', '音量 -'],
  ['power', '电源'],
  ['menu', '菜单'],
  ['notification', '通知栏'],
].map(([key, zh]) => ({ value: key, label: bilingual(key, zh) }))

const APP_ACTIONS = [
  { value: 'launch', label: bilingual('launch', '启动') },
  { value: 'stop', label: bilingual('stop', '停止') },
  { value: 'clear', label: bilingual('clear', '清除数据') },
  { value: 'restart', label: bilingual('restart', '重启') },
  { value: 'grant', label: bilingual('grant', '授权') },
]

const ASSERT_KINDS = [
  { value: 'exists', label: bilingual('exists', '存在') },
  { value: 'not_exists', label: bilingual('not_exists', '不存在') },
  { value: 'text_contains', label: bilingual('text_contains', '文本包含') },
  { value: 'foreground', label: bilingual('foreground', '前台应用') },
]

const scriptOptions = computed(() =>
  scriptGroups.value.map((group) => ({
    projectId: group.projectId,
    label: group.name,
    options: group.scripts.map((script) => ({
      value: script.id,
      label: `${script.name}（${script.step_count ?? script.data?.steps?.length ?? '?'} 节点）`,
    })),
  })),
)

const childVariableDefaults = computed<Record<string, string>>(() => {
  const variables = childScriptQuery.data.value?.data?.variables
  return variables && typeof variables === 'object' ? variables : {}
})

const childUsedVariables = computed<string[]>(() => {
  const data = childScriptQuery.data.value?.data
  // 只扫描 steps：子脚本变量默认值里的 {{root.x}} 不是“节点用了未声明变量”。
  return data ? collectUsedVariables(data.steps ?? []) : []
})

const childDeclaredNames = computed<string[]>(() => Object.keys(childVariableDefaults.value))

// 映射表展示子脚本的固定参数表：声明的全部变量 + 用到但未声明的变量。
const childVariableNames = computed<string[]>(() => {
  const out = [...childDeclaredNames.value]
  for (const name of childUsedVariables.value) {
    if (!out.includes(name)) out.push(name)
  }
  return out
})

// 子脚本用到但没声明的变量：显式传参模式下必须在这里填值，否则运行时会保留字面量并告警。
const childUndeclaredVariables = computed<string[]>(() =>
  childUsedVariables.value.filter((name) => !childDeclaredNames.value.includes(name)),
)

// 子脚本默认值里引用了根变量/父脚本变量：子脚本运行时不解析这些名字，必须由父级映射传入。
const childRootRefs = computed<string[]>(() => {
  const declared = new Set(childDeclaredNames.value)
  const out = new Set<string>()
  for (const value of Object.values(childVariableDefaults.value)) {
    for (const ref of parseVariableNames(String(value ?? ''))) {
      if (!declared.has(ref)) out.add(ref)
    }
  }
  return [...out].sort()
})

const parentVarExample = '{{父变量}}'

const childSettingsSummary = computed<string>(() => {
  const settings = childScriptQuery.data.value?.data?.settings
  if (!settings) return ''
  const retry = settings.retry
    ? `重试 ${settings.retry.count} 次（间隔 ${settings.retry.interval_ms} ms）`
    : '重试关'
  const onFail = settings.on_fail === 'continue' ? '失败后继续' : '失败后中止'
  const screenshot = settings.screenshot_on_fail ? '失败截图开' : '失败截图关'
  const timeout = settings.default_timeout_ms ?? 8000
  const before = settings.default_delay_before_ms ?? 0
  const after = settings.default_delay_after_ms ?? 0
  return `子脚本自身默认：${retry} · 停顿 ${before}/${after} ms · ${onFail} · ${screenshot} · 默认超时 ${timeout} ms`
})

function patch(partial: Record<string, unknown>): void {
  emit('change', { ...props.params, ...partial })
}

function setTarget(field: string, target: Target | null): void {
  if (target) patch({ [field]: target })
}

function waitMode(mode: 'sleep' | 'until'): void {
  patch({ mode })
}

const needsTarget = computed(
  () => p.value.kind === 'exists' || p.value.kind === 'not_exists' || p.value.kind === 'text_contains',
)
const needsAssertValue = computed(() => p.value.kind === 'text_contains' || p.value.kind === 'foreground')
</script>

<template>
  <!-- click -->
  <template v-if="type === 'click'">
    <el-form-item>
      <TargetEditor
        mode-switch="hidden"
        :value="p.target as Target"
        @update:value="setTarget('target', $event)"
      />
    </el-form-item>
  </template>

  <!-- long_click -->
  <template v-else-if="type === 'long_click'">
    <el-form-item>
      <TargetEditor
        mode-switch="hidden"
        :value="p.target as Target"
        @update:value="setTarget('target', $event)"
      />
    </el-form-item>
    <el-form-item label="长按时长 (ms)">
      <el-input-number
        :model-value="p.duration_ms ?? 800"
        size="small"
        :min="100"
        :max="10000"
        controls-position="right"
        @update:model-value="patch({ duration_ms: numberOrNull($event) ?? 800 })"
      />
    </el-form-item>
  </template>

  <!-- swipe / drag -->
  <template v-else-if="type === 'swipe' || type === 'drag'">
    <el-form-item label="起点（from）" required>
      <TargetEditor :value="p.from as Target" @update:value="setTarget('from', $event)" />
    </el-form-item>
    <el-form-item label="终点（to）" required>
      <TargetEditor :value="p.to as Target" @update:value="setTarget('to', $event)" />
    </el-form-item>
    <el-form-item label="持续时间 (ms)">
      <el-input-number
        :model-value="p.duration_ms ?? (type === 'drag' ? 1000 : 300)"
        size="small"
        :min="50"
        :max="10000"
        controls-position="right"
        @update:model-value="patch({ duration_ms: numberOrNull($event) ?? (type === 'drag' ? 1000 : 300) })"
      />
    </el-form-item>
  </template>

  <!-- input -->
  <template v-else-if="type === 'input'">
    <el-form-item label="输入文本" required>
      <VariableField
        :model-value="p.text ?? ''"
        multiline
        :rows="2"
        placeholder="支持 {{var}} 变量插值"
        @update:model-value="patch({ text: $event })"
      />
    </el-form-item>
    <el-form-item label="定位输入框（可选）">
      <TargetEditor
        allow-null
        :value="(p.target as Target | null) ?? null"
        @update:value="patch({ target: $event })"
      />
    </el-form-item>
    <el-form-item>
      <div class="row">
        <el-switch
          :model-value="Boolean(p.clear_first)"
          size="small"
          @update:model-value="patch({ clear_first: Boolean($event) })"
        />
        <span class="small">输入前清空输入框</span>
      </div>
    </el-form-item>
    <el-form-item>
      <div class="row">
        <el-switch
          :model-value="Boolean(p.hide_keyboard)"
          size="small"
          @update:model-value="patch({ hide_keyboard: Boolean($event) })"
        />
        <span class="small">输入后收起键盘（避免键盘盖住下面的按钮，点击落到键盘上）</span>
      </div>
    </el-form-item>
  </template>

  <!-- key -->
  <template v-else-if="type === 'key'">
    <el-form-item label="按键（key）">
      <el-select
        :model-value="p.key ?? ''"
        size="small"
        clearable
        placeholder="选择按键名"
        style="width: 220px"
        @update:model-value="patch({ key: $event || undefined, keycode: undefined })"
      >
        <el-option
          v-for="option in KEY_OPTIONS"
          :key="option.value"
          :value="option.value"
          :label="option.label"
        />
      </el-select>
    </el-form-item>
    <el-form-item label="或 keycode（按键码）">
      <el-input-number
        :model-value="p.keycode ?? undefined"
        size="small"
        :min="0"
        placeholder="例如 4（返回键）"
        controls-position="right"
        style="width: 220px"
        @update:model-value="patch({ keycode: numberOrNull($event) ?? undefined, key: undefined })"
      />
    </el-form-item>
    <div class="hint">key 与 keycode 二选一，优先 key。</div>
  </template>

  <!-- wait -->
  <template v-else-if="type === 'wait'">
    <Notice severity="info" variant="compact" title="等待节点会进入步骤表，并受节点超时限制">
      固定等待会真实占用执行时间；等待元素会按轮询间隔检查，超时按失败处理。
    </Notice>
    <el-form-item label="等待模式">
      <el-radio-group
        :model-value="p.mode ?? 'sleep'"
        size="small"
        @update:model-value="waitMode($event as 'sleep' | 'until')"
      >
        <el-radio-button value="sleep">固定等待</el-radio-button>
        <el-radio-button value="until">等待元素</el-radio-button>
      </el-radio-group>
    </el-form-item>
    <template v-if="p.mode === 'until'">
      <el-form-item>
        <TargetEditor
          mode-switch="hidden"
          :value="p.target as Target"
          @update:value="setTarget('target', $event)"
        />
      </el-form-item>
      <div class="row wrap" style="gap: 12px">
        <el-form-item label="状态">
          <el-select
            :model-value="p.state ?? 'visible'"
            size="small"
            style="width: 150px"
            @update:model-value="patch({ state: $event })"
          >
            <el-option value="visible" :label="bilingual('visible', '可见')" />
            <el-option value="gone" :label="bilingual('gone', '消失')" />
          </el-select>
        </el-form-item>
        <el-form-item>
          <template #label>
            等待超时 (ms)
            <HelpTip text="元素在此时长内未达到目标状态则失败。" />
          </template>
          <el-input-number
            :model-value="p.timeout_ms ?? 5000"
            size="small"
            :min="100"
            :max="600000"
            controls-position="right"
            @update:model-value="patch({ timeout_ms: numberOrNull($event) ?? 5000 })"
          />
        </el-form-item>
        <el-form-item label="轮询间隔 (ms)">
          <el-input-number
            :model-value="p.interval_ms ?? 350"
            size="small"
            :min="50"
            :max="5000"
            controls-position="right"
            @update:model-value="patch({ interval_ms: numberOrNull($event) ?? 350 })"
          />
        </el-form-item>
      </div>
    </template>
    <el-form-item v-else label="等待时长 (ms)" required>
      <el-input-number
        :model-value="p.ms ?? 1000"
        size="small"
        :min="0"
        :max="600000"
        controls-position="right"
        @update:model-value="patch({ ms: numberOrNull($event) ?? 1000 })"
      />
    </el-form-item>
  </template>

  <!-- app -->
  <template v-else-if="type === 'app'">
    <el-form-item label="操作">
      <el-select
        :model-value="p.action ?? 'launch'"
        size="small"
        style="width: 200px"
        @update:model-value="patch({ action: $event })"
      >
        <el-option
          v-for="option in APP_ACTIONS"
          :key="option.value"
          :value="option.value"
          :label="option.label"
        />
      </el-select>
    </el-form-item>
    <Notice v-if="p.action === 'clear'" severity="warning" variant="compact" style="margin: -8px 0 8px">
      清空该应用全部数据，属于破坏性操作；建议把「重跑安全性」设为 destructive。
      <HelpTip
        text="清理后平台会自动重新授予该应用声明的运行时权限（通知/存储/相机等），避免启动时系统授权框挡住脚本。"
      />
    </Notice>
    <div v-if="p.action === 'grant'" class="hint" style="margin: -8px 0 8px">
      补齐应用声明的运行时权限；不清数据、也不启动应用。
      <HelpTip
        text="逐个执行 pm grant；只处理 Android 运行时权限（通知/存储/相机等），失败的项会跳过。清数据后平台会自动重授，可不单独加这一步。"
      />
    </div>
    <el-form-item label="package">
      <VariableField
        :model-value="p.package ?? ''"
        size="small"
        placeholder="com.example.app，或 {{package}}"
        style="max-width: 360px"
        @update:model-value="patch({ package: $event || null })"
      />
    </el-form-item>
    <el-form-item
      v-if="(p.action ?? 'launch') === 'launch' || p.action === 'restart'"
      label="activity（可选）"
    >
      <VariableField
        :model-value="p.activity ?? ''"
        size="small"
        placeholder="默认 launcher activity"
        style="max-width: 360px"
        @update:model-value="patch({ activity: $event || null })"
      />
    </el-form-item>
  </template>

  <!-- shell -->
  <template v-else-if="type === 'shell'">
    <el-form-item label="命令" required>
      <VariableField
        :model-value="p.command ?? ''"
        multiline
        :rows="3"
        placeholder="adb shell 命令，支持 {{var}}"
        @update:model-value="patch({ command: $event })"
      />
    </el-form-item>
    <div class="row wrap" style="gap: 12px">
      <el-form-item label="超时 (ms)">
        <el-input-number
          :model-value="p.timeout_ms ?? 10000"
          size="small"
          :min="100"
          :max="600000"
          controls-position="right"
          @update:model-value="patch({ timeout_ms: numberOrNull($event) ?? 10000 })"
        />
      </el-form-item>
      <el-form-item label="检查退出码">
        <el-switch
          :model-value="p.check_exit_code !== false"
          size="small"
          @update:model-value="patch({ check_exit_code: Boolean($event) })"
        />
      </el-form-item>
    </div>
  </template>

  <!-- assert -->
  <template v-else-if="type === 'assert'">
    <el-form-item label="断言类型">
      <el-select
        :model-value="p.kind ?? 'exists'"
        size="small"
        style="width: 220px"
        @update:model-value="patch({ kind: $event })"
      >
        <el-option
          v-for="option in ASSERT_KINDS"
          :key="option.value"
          :value="option.value"
          :label="option.label"
        />
      </el-select>
    </el-form-item>
    <el-form-item v-if="needsTarget">
      <TargetEditor
        mode-switch="hidden"
        :value="p.target as Target"
        @update:value="setTarget('target', $event)"
      />
    </el-form-item>
    <el-form-item v-if="needsAssertValue" :label="p.kind === 'foreground' ? '前台包名' : '包含文本'" required>
      <VariableField
        :model-value="p.value ?? ''"
        size="small"
        :placeholder="p.kind === 'foreground' ? 'com.example.app，或 {{package}}' : '期望包含的文本'"
        style="max-width: 360px"
        @update:model-value="patch({ value: $event || null })"
      />
    </el-form-item>
  </template>

  <!-- sub_script -->
  <template v-else-if="type === 'sub_script'">
    <el-form-item label="脚本" required>
      <el-select
        :model-value="p.script_id || ''"
        size="small"
        filterable
        :loading="scriptsQuery.isLoading.value"
        placeholder="选择脚本"
        style="width: 100%"
        @update:model-value="patch({ script_id: $event })"
      >
        <el-option-group
          v-for="group in scriptOptions"
          :key="group.projectId ?? '__unassigned'"
          :label="group.label"
        >
          <el-option
            v-for="option in group.options"
            :key="option.value"
            :value="option.value"
            :label="option.label"
          />
        </el-option-group>
      </el-select>
    </el-form-item>
    <el-form-item label="变量覆盖（可选）">
      <KeyValueEditor
        :value="p.variables ?? {}"
        :preset-keys="childVariableNames"
        :preset-defaults="childVariableDefaults"
        :allow-add="false"
        :empty-means-unset="true"
        variable-picker
        empty-hint="子脚本没有声明或使用变量，无需覆盖"
        @update:value="patch({ variables: $event })"
      />
    </el-form-item>
    <div v-if="childVariableNames.length > 0" class="hint sub-script-vars-hint">
      子脚本不继承父脚本变量，只接收这里显式传入的值；值可写 {{ parentVarExample }} 引用父脚本变量。
    </div>
    <div v-if="childUndeclaredVariables.length > 0" class="hint sub-script-vars-warn">
      子脚本用到但未声明：{{ childUndeclaredVariables.join('、') }}；不填值会在运行时保持原样并告警。
    </div>
    <div v-if="childRootRefs.length > 0" class="hint sub-script-vars-warn">
      子脚本默认值引用了父脚本/根变量：{{ childRootRefs.join('、') }}；请在左侧映射里显式传值。
    </div>
    <div v-else-if="childScriptQuery.isLoading.value" class="hint">正在读取子脚本变量…</div>
    <div v-if="childSettingsSummary" class="hint sub-script-defaults">{{ childSettingsSummary }}</div>
  </template>

  <!-- screenshot -->
  <template v-else-if="type === 'screenshot'">
    <el-form-item label="截图名称（可选）">
      <VariableField
        :model-value="p.name ?? ''"
        size="small"
        placeholder="自动命名"
        style="max-width: 360px"
        @update:model-value="patch({ name: $event || null })"
      />
    </el-form-item>
  </template>
</template>

<style scoped>
.sub-script-vars-hint {
  margin: -6px 0 8px;
}

.sub-script-vars-warn {
  margin: -2px 0 8px;
  color: var(--amber);
}

.sub-script-defaults {
  margin: 0 0 6px;
}
</style>
