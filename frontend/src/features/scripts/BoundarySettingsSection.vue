<script setup lang="ts">
// 运行边界规则编辑器（v0.4.3）：模式/允许包/总次数 + 显式弹窗规则列表。
// 界面只做基本必填提示，最终合法性以后端 validate_script 为准。
import { computed } from 'vue'

import NumberField from '@/components/NumberField.vue'
import ParamField from '@/components/ParamField.vue'
import Notice from '@/components/Notice.vue'
import type { BoundaryDismiss, BoundaryRule, BoundarySettings, BoundaryTargetBy } from '@/types/api'

import {
  BOUNDARY_DISMISS_TYPE_OPTIONS,
  BOUNDARY_MODE_OPTIONS,
  BOUNDARY_TARGET_BY_OPTIONS,
  boundaryRuleMissingFields,
  boundaryRuleNeedsText,
  createBoundaryRule,
  isInAppRule,
  normalizeBoundary,
  withDismissType,
} from './lib/boundary'

const props = defineProps<{ modelValue: BoundarySettings }>()
const emit = defineEmits<{ 'update:modelValue': [value: BoundarySettings] }>()

const value = computed(() => normalizeBoundary(props.modelValue))

function patch(partial: Partial<BoundarySettings>): void {
  emit('update:modelValue', { ...value.value, ...partial })
}

function patchRule(index: number, partial: Partial<BoundaryRule>): void {
  const rules = value.value.rules.map((rule, pos) =>
    pos === index ? { ...rule, ...partial } : rule,
  )
  patch({ rules })
}

function addRule(): void {
  patch({ rules: [...value.value.rules, createBoundaryRule(value.value.rules)] })
}

function removeRule(index: number): void {
  patch({ rules: value.value.rules.filter((_, pos) => pos !== index) })
}

function moveRule(index: number, delta: number): void {
  const target = index + delta
  const rules = [...value.value.rules]
  if (target < 0 || target >= rules.length) return
  const [item] = rules.splice(index, 1)
  if (item) rules.splice(target, 0, item)
  patch({ rules })
}

function setMode(mode: string): void {
  patch({ mode: mode === 'strict' || mode === 'auto' ? mode : 'off' })
}

function setDismissType(index: number, type: string): void {
  const rule = value.value.rules[index]
  if (!rule) return
  patchRule(index, { dismiss: withDismissType(rule, type === 'key' ? 'key' : 'click') })
}

function setTargetBy(index: number, by: string): void {
  const rule = value.value.rules[index]
  if (!rule || rule.dismiss.type !== 'click') return
  const targetBy: BoundaryTargetBy = by === 'resource_id' || by === 'content_desc' ? by : 'text'
  patchRule(index, {
    dismiss: { type: 'click', target: { ...rule.dismiss.target, by: targetBy } },
  })
}

function setTargetValue(index: number, raw: string): void {
  const rule = value.value.rules[index]
  if (!rule || rule.dismiss.type !== 'click') return
  patchRule(index, {
    dismiss: { type: 'click', target: { ...rule.dismiss.target, value: String(raw ?? '') } },
  })
}

function dismissOf(rule: BoundaryRule): BoundaryDismiss {
  return rule.dismiss
}

function ruleTextRequired(rule: BoundaryRule): boolean {
  return boundaryRuleNeedsText(rule, value.value.allowed_packages)
}

function ruleInApp(rule: BoundaryRule): boolean {
  return isInAppRule(rule, value.value.allowed_packages)
}
</script>

<template>
  <div class="boundary-section" data-test="boundary-section">
    <div class="form-grid form-grid--dense">
      <ParamField
        label="边界模式"
        help="off 不检测；strict 只检查前台包名；auto 先按规则处理弹窗，处理不了或未命中规则即终止运行。边界取根脚本配置并贯穿子脚本。"
      >
        <el-select
          data-test="boundary-mode"
          :model-value="value.mode"
          style="width: 100%"
          @update:model-value="setMode"
        >
          <el-option
            v-for="option in BOUNDARY_MODE_OPTIONS"
            :key="option.value"
            :value="option.value"
            :label="option.label"
          />
        </el-select>
      </ParamField>
      <NumberField
        v-if="value.mode !== 'off'"
        data-test="boundary-max-handled"
        label="总处理次数上限"
        help="auto 模式本次运行成功处理弹窗的总次数上限（1..100）。"
        :model-value="value.max_handled_per_run"
        :min="1"
        :max="100"
        :empty-value="10"
        @update:model-value="patch({ max_handled_per_run: $event ?? 10 })"
      />
    </div>

    <template v-if="value.mode !== 'off'">
      <ParamField label="允许在前台的应用包名" required>
        <el-select
          data-test="boundary-allowed"
          multiple
          filterable
          allow-create
          default-first-option
          :model-value="value.allowed_packages"
          placeholder="输入包名后回车添加，例如 com.example.game"
          style="width: 100%"
          @update:model-value="patch({ allowed_packages: ($event as string[]) ?? [] })"
        >
          <el-option
            v-for="pkg in value.allowed_packages"
            :key="pkg"
            :label="pkg"
            :value="pkg"
          />
        </el-select>
        <span class="hint">离开这些包名即视为越界；合法的跨应用跳转需把目标包加入。</span>
      </ParamField>

      <Notice
        v-if="value.mode === 'strict' && value.rules.length > 0"
        severity="warning"
        variant="compact"
        title="strict 模式忽略规则"
      >
        strict 只检查前台包名，下面配置的规则不会生效（保存时后端会给出警告）。
      </Notice>

      <Notice
        v-if="value.mode === 'auto' && value.rules.length === 0"
        data-test="boundary-no-rules-notice"
        severity="warning"
        variant="compact"
        title="越界将直接终止"
      >
        未配置任何规则时，前台离开允许包会立即终止运行。
      </Notice>

      <div class="boundary-rules">
        <div class="boundary-rules-head">
          <span class="boundary-rules-title">显式弹窗规则</span>
          <span class="hint">{{ value.rules.length }} 条</span>
        </div>

        <div
          v-for="(rule, index) in value.rules"
          :key="index"
          class="boundary-rule"
          :data-rule-index="index"
        >
          <div class="boundary-rule-head">
            <el-input
              data-test="boundary-rule-id"
              :model-value="rule.id"
              placeholder="规则 id（字母/数字/_/-）"
              @update:model-value="patchRule(index, { id: String($event ?? '') })"
            />
            <div class="boundary-rule-actions">
              <button
                type="button"
                class="boundary-mini-btn"
                data-test="boundary-rule-up"
                :disabled="index === 0"
                @click="moveRule(index, -1)"
              >
                上移
              </button>
              <button
                type="button"
                class="boundary-mini-btn"
                data-test="boundary-rule-down"
                :disabled="index === value.rules.length - 1"
                @click="moveRule(index, 1)"
              >
                下移
              </button>
              <button
                type="button"
                class="boundary-mini-btn danger"
                data-test="boundary-rule-remove"
                @click="removeRule(index)"
              >
                删除
              </button>
            </div>
          </div>

          <div class="form-grid">
            <ParamField label="命中前台包名" required>
              <el-select
                data-test="boundary-rule-packages"
                multiple
                filterable
                allow-create
                default-first-option
                :model-value="rule.when_package"
                placeholder="包名"
                style="width: 100%"
                @update:model-value="patchRule(index, { when_package: ($event as string[]) ?? [] })"
              >
                <el-option
                  v-for="pkg in rule.when_package"
                  :key="pkg"
                  :label="pkg"
                  :value="pkg"
                />
              </el-select>
            </ParamField>
            <ParamField label="命中文本（任一）" :required="ruleInApp(rule)">
              <el-select
                data-test="boundary-rule-texts"
                multiple
                filterable
                allow-create
                default-first-option
                :model-value="rule.when_text_any"
                placeholder="任一文本出现即命中"
                style="width: 100%"
                @update:model-value="patchRule(index, { when_text_any: ($event as string[]) ?? [] })"
              >
                <el-option
                  v-for="text in rule.when_text_any"
                  :key="text"
                  :label="text"
                  :value="text"
                />
              </el-select>
              <span
                v-if="ruleTextRequired(rule)"
                class="hint boundary-warn"
                data-test="boundary-rule-text-required"
              >
                应用内规则（when_package 含允许包）必须填写命中文本。
              </span>
            </ParamField>
          </div>

          <div class="form-grid">
            <ParamField label="处理动作">
              <el-select
                data-test="boundary-rule-dismiss-type"
                :model-value="rule.dismiss.type"
                style="width: 100%"
                @update:model-value="setDismissType(index, $event)"
              >
                <el-option
                  v-for="option in BOUNDARY_DISMISS_TYPE_OPTIONS"
                  :key="option.value"
                  :value="option.value"
                  :label="option.label"
                />
              </el-select>
            </ParamField>

            <template v-if="dismissOf(rule).type === 'click'">
              <ParamField label="点击目标">
                <div class="boundary-target-row">
                  <el-select
                    data-test="boundary-rule-target-by"
                    :model-value="rule.dismiss.type === 'click' ? rule.dismiss.target.by : 'text'"
                    style="width: 46%"
                    @update:model-value="setTargetBy(index, $event)"
                  >
                    <el-option
                      v-for="option in BOUNDARY_TARGET_BY_OPTIONS"
                      :key="option.value"
                      :value="option.value"
                      :label="option.label"
                    />
                  </el-select>
                  <el-input
                    data-test="boundary-rule-target-value"
                    :model-value="rule.dismiss.type === 'click' ? rule.dismiss.target.value : ''"
                    placeholder="目标值"
                    @update:model-value="setTargetValue(index, $event)"
                  />
                </div>
              </ParamField>
            </template>
            <ParamField v-else label="按键">
              <span class="hint">返回键（back）</span>
            </ParamField>

            <NumberField
              data-test="boundary-rule-max"
              label="单规则次数上限"
              help="同一规则本次运行成功处理的次数上限（1..20）。"
              :model-value="rule.max_per_run"
              :min="1"
              :max="20"
              :empty-value="1"
              @update:model-value="patchRule(index, { max_per_run: $event ?? 1 })"
            />
          </div>

          <span
            v-if="boundaryRuleMissingFields(rule)"
            class="hint boundary-warn"
            data-test="boundary-rule-missing"
          >
            请填写规则 id 与命中包名（最终以后端校验为准）。
          </span>
        </div>

        <button
          type="button"
          class="boundary-add-btn"
          data-test="boundary-add-rule"
          @click="addRule"
        >
          + 添加规则
        </button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.boundary-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.boundary-rules {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.boundary-rules-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.boundary-rules-title {
  color: var(--ink-2);
  font-size: 11.5px;
  font-weight: 600;
}

.boundary-rule {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--surface-2);
}

.boundary-rule-head {
  display: flex;
  align-items: center;
  gap: 6px;
}

.boundary-rule-actions {
  display: flex;
  flex: none;
  gap: 4px;
}

.boundary-mini-btn,
.boundary-add-btn {
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--line-2);
  border-radius: 6px;
  background: transparent;
  color: var(--muted);
  font-size: 11px;
  cursor: pointer;
}

.boundary-mini-btn:hover:not(:disabled),
.boundary-add-btn:hover {
  border-color: var(--accent-line);
  color: var(--accent);
}

.boundary-mini-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.boundary-mini-btn.danger:hover {
  border-color: var(--red);
  color: var(--red);
}

.boundary-add-btn {
  align-self: flex-start;
  border-style: dashed;
}

.boundary-target-row {
  display: flex;
  gap: 6px;
  width: 100%;
  min-width: 0;
}

.boundary-warn {
  color: var(--amber);
}

.form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

@container (max-width: 639px) {
  .form-grid {
    grid-template-columns: 1fr;
  }
}
</style>
