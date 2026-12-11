<script setup lang="ts">
// 节点编辑表单：基本信息 / 执行条件 / 执行目标（ParamsEditor）/ 超时与停顿 / 失败处理 / 高级元数据。
// 各分区拆成子组件，本组件只做编排与跨分区共享状态（节点变量上下文、条件、参数）。
import { computed, ref } from 'vue'

import type { Retry, StepNode } from '@/types/api'
import { useScriptVariables } from '@/composables/useScriptVariables'
import { collectUsedVariables, missingVariables } from '@/lib/scriptVars'

import { locatorModeOf, withLocatorMode, type LocatorMode } from '@/lib/target'

import { hasPrimaryTarget, primaryTargetOf } from './lib/nodeTarget'
import { RERUN_SAFETY_OPTIONS } from './nodeDefaults'
import LocatorModeSwitch from './LocatorModeSwitch.vue'
import NodeFailureSection from './NodeFailureSection.vue'
import NodeTimingSection from './NodeTimingSection.vue'
import InlineNoteField from './InlineNoteField.vue'
import ParamsEditor from './ParamsEditor.vue'
import WhenEditor from './WhenEditor.vue'
import HelpTip from '@/components/HelpTip.vue'
import Notice from '@/components/Notice.vue'

const props = withDefaults(
  defineProps<{
    node: StepNode
    steps: StepNode[]
    defaultOnFail: 'abort' | 'continue'
    defaultTimeoutMs: number
    defaultDelayBeforeMs: number
    defaultDelayAfterMs: number
    defaultRetry: Retry | null
    /** 脚本设置里的失败截图主开关；关闭时节点开关不生效。 */
    scriptScreenshotOnFail: boolean
  }>(),
  { scriptScreenshotOnFail: true },
)

const emit = defineEmits<{
  change: [node: StepNode]
}>()

const advancedOpen = ref<string[]>([])

// 单主目标节点（点击 / 长按 / 目标类断言 / 等待元素）的定位方式切换放在卡片头右侧，
// 与 mockup 一致；手势起点终点、输入的可选目标仍在字段行内切换（见 ParamsEditor）。
const showTargetModeSwitch = computed(() => hasPrimaryTarget(props.node))
const targetMode = computed<LocatorMode>(() => locatorModeOf(primaryTargetOf(props.node)))

function setTargetMode(mode: LocatorMode): void {
  const target = primaryTargetOf(props.node)
  if (!target) return
  patch({ params: { ...props.node.params, target: withLocatorMode(target, mode) } })
}

// 当前节点 params/when 里用到、但脚本 variables 没声明的变量：运行时会原样保留，提前提示。
const scriptVariables = useScriptVariables()
const nodeUsedVariables = computed(() =>
  collectUsedVariables({ params: props.node.params, when: props.node.when }),
)
const nodeMissingVariables = computed(() =>
  scriptVariables ? missingVariables(scriptVariables.variables.value, nodeUsedVariables.value) : [],
)

function declareNodeVariable(name: string): void {
  scriptVariables?.addVariable(name)
}

/** 参数分区的标题：目标类节点叫「执行目标」，与 mockup 对齐；其它类型按域命名。 */
const paramsSectionTitle = computed(() => {
  switch (props.node.type) {
    case 'click':
    case 'long_click':
    case 'input':
    case 'assert':
      return '执行目标'
    case 'wait':
      return '等待参数'
    case 'swipe':
    case 'drag':
      return '手势参数'
    case 'sub_script':
      return '子脚本'
    case 'screenshot':
      return '截图参数'
    default:
      return '动作参数'
  }
})

/** 子脚本节点的传参规则（原来铺在表单里的三段说明，收进标题旁 HelpTip）。 */
const subScriptHelp = [
  '子脚本只接收「变量覆盖」里显式传入的值，不会自动继承父脚本变量，也读不到根变量。',
  '值可以写 {{父脚本变量}} 引用父脚本变量；留空表示不传，回退到子脚本自己的默认值。',
  '本节点的重试/停顿/超时/失败策略作用于整段子脚本调用：重试会从子脚本第一步重跑；子脚本内部节点用自己的设置。',
].join('\n')

function patch(partial: Partial<StepNode>): void {
  emit('change', { ...props.node, ...partial })
}

function setWhen(value: StepNode['when']): void {
  patch({ when: value })
}
</script>

<template>
  <div class="node-editor">
    <el-form class="node-editor-form" label-position="top" size="small" @submit.prevent>
      <section class="editor-section">
        <div class="editor-section-title">基本信息</div>
        <div class="form-grid">
          <el-form-item label="节点名称" class="full">
            <el-input
              class="node-name-input"
              :model-value="node.name"
              size="small"
              placeholder="节点名称"
              aria-label="节点名称"
              @update:model-value="patch({ name: $event })"
            />
          </el-form-item>
          <el-form-item label="备注" class="full">
            <InlineNoteField
              :model-value="node.description"
              placeholder="暂无～"
              aria-label="节点备注"
              @update:model-value="patch({ description: $event })"
            />
          </el-form-item>
        </div>
      </section>

      <section class="editor-section form-sect--cond">
        <WhenEditor :model-value="node.when" @update:model-value="setWhen" />
      </section>

      <section class="editor-section">
        <div class="editor-section-title">
          {{ paramsSectionTitle }}
          <LocatorModeSwitch
            v-if="showTargetModeSwitch"
            class="section-mode-switch"
            :model-value="targetMode"
            @update:model-value="setTargetMode"
          />
          <HelpTip v-if="node.type === 'sub_script'" :text="subScriptHelp" />
        </div>
        <ParamsEditor :type="node.type" :params="node.params" @change="patch({ params: $event })" />
        <Notice
          v-if="nodeMissingVariables.length > 0"
          class="node-var-warning"
          severity="warning"
          title="当前节点使用了未声明的脚本变量"
        >
          <div class="row wrap node-var-warning-body">
            <span class="hint">
              运行时若没有覆盖，<code class="code-text" v-pre>{{var}}</code> 会原样传给设备
            </span>
            <el-button
              v-for="name in nodeMissingVariables"
              :key="name"
              size="small"
              text
              type="primary"
              @click="declareNodeVariable(name)"
            >
              {{ name }} · 声明
            </el-button>
          </div>
        </Notice>
      </section>

      <NodeTimingSection
        :node="node"
        :default-timeout-ms="defaultTimeoutMs"
        :default-delay-before-ms="defaultDelayBeforeMs"
        :default-delay-after-ms="defaultDelayAfterMs"
        :default-retry="defaultRetry"
        @change="patch"
      />

      <NodeFailureSection
        :node="node"
        :steps="steps"
        :default-on-fail="defaultOnFail"
        :default-retry="defaultRetry"
        :script-screenshot-on-fail="scriptScreenshotOnFail"
        @change="patch"
      />

      <section class="editor-section form-sect--advanced">
        <el-collapse v-model="advancedOpen">
          <el-collapse-item name="advanced">
            <template #title>
              高级 / 元数据
              <span class="hint" style="margin-left: 6px">重跑安全性、标签</span>
            </template>
            <div class="form-grid">
              <el-form-item>
                <template #label>
                  重跑安全性
                  <HelpTip
                    text="safe 可安全重跑；stateful 依赖运行状态；destructive 会清数据，恢复时必须确认。"
                  />
                </template>
                <el-select
                  :model-value="node.rerun_safety"
                  style="width: 100%"
                  @update:model-value="patch({ rerun_safety: $event })"
                >
                  <el-option
                    v-for="option in RERUN_SAFETY_OPTIONS"
                    :key="option.value"
                    :value="option.value"
                    :label="option.label"
                  />
                </el-select>
              </el-form-item>
              <el-form-item label="标签">
                <el-select
                  :model-value="node.tags"
                  multiple
                  filterable
                  allow-create
                  default-first-option
                  :reserve-keyword="false"
                  placeholder="回车添加标签"
                  style="width: 100%"
                  @update:model-value="patch({ tags: $event as string[] })"
                />
              </el-form-item>
            </div>
          </el-collapse-item>
        </el-collapse>
      </section>
    </el-form>
  </div>
</template>

<style scoped>
.node-name-input {
  width: 100%;
}

.node-editor-form :deep(.el-form-item__label) {
  margin-bottom: 4px;
  color: var(--muted);
  font-size: 11px;
  line-height: 1.3;
}

.section-mode-switch {
  margin-left: auto;
}

.node-var-warning {
  margin: 8px 0 0;
}

.node-var-warning-body {
  gap: 4px;
  margin-top: 3px;
}
</style>
