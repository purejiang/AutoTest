// 运行边界（v0.4.3）纯逻辑：默认值归一、规则构造与基本必填判断。
// 界面只做基本必填提示，合法性最终以后端 validate_script 为准。
import type {
  BoundaryDismiss,
  BoundaryMode,
  BoundaryRule,
  BoundarySettings,
  BoundaryTargetBy,
} from '@/types/api'

export const DEFAULT_BOUNDARY_SETTINGS: BoundarySettings = {
  mode: 'off',
  allowed_packages: [],
  max_handled_per_run: 10,
  rules: [],
}

export const BOUNDARY_MODE_OPTIONS: Array<{ value: BoundaryMode; label: string }> = [
  { value: 'off', label: 'off（关闭）' },
  { value: 'strict', label: 'strict（只检查前台包名）' },
  { value: 'auto', label: 'auto（按规则处理，否则终止）' },
]

export const BOUNDARY_DISMISS_TYPE_OPTIONS: Array<{ value: BoundaryDismiss['type']; label: string }> = [
  { value: 'click', label: '点击目标' },
  { value: 'key', label: '返回键（back）' },
]

export const BOUNDARY_TARGET_BY_OPTIONS: Array<{ value: BoundaryTargetBy; label: string }> = [
  { value: 'text', label: 'text（文本）' },
  { value: 'resource_id', label: 'resource_id（资源 ID）' },
  { value: 'content_desc', label: 'content_desc（描述）' },
]

function normalizeDismiss(raw: unknown): BoundaryDismiss {
  const value = (raw ?? {}) as Partial<BoundaryDismiss> & {
    target?: Partial<{ by: BoundaryTargetBy; value: string }>
  }
  if (value.type === 'key') return { type: 'key', key: 'back' }
  const by = value.target?.by
  const normalizedBy: BoundaryTargetBy =
    by === 'resource_id' || by === 'content_desc' ? by : 'text'
  return {
    type: 'click',
    target: { by: normalizedBy, value: String(value.target?.value ?? '') },
  }
}

export function normalizeBoundaryRule(raw: Partial<BoundaryRule> | null | undefined): BoundaryRule {
  const maxPerRun = Number(raw?.max_per_run)
  return {
    id: String(raw?.id ?? ''),
    when_package: Array.isArray(raw?.when_package) ? raw.when_package.map(String) : [],
    when_text_any: Array.isArray(raw?.when_text_any) ? raw.when_text_any.map(String) : [],
    dismiss: normalizeDismiss(raw?.dismiss),
    max_per_run: Number.isFinite(maxPerRun) && maxPerRun > 0 ? maxPerRun : 1,
  }
}

export function normalizeBoundary(raw?: Partial<BoundarySettings> | null): BoundarySettings {
  const mode: BoundaryMode = raw?.mode === 'strict' || raw?.mode === 'auto' ? raw.mode : 'off'
  const maxHandled = Number(raw?.max_handled_per_run)
  return {
    mode,
    allowed_packages: Array.isArray(raw?.allowed_packages) ? raw.allowed_packages.map(String) : [],
    max_handled_per_run:
      Number.isFinite(maxHandled) && maxHandled > 0 ? Math.min(100, Math.round(maxHandled)) : 10,
    rules: Array.isArray(raw?.rules) ? raw.rules.map((rule) => normalizeBoundaryRule(rule)) : [],
  }
}

export function createBoundaryRule(existing: BoundaryRule[]): BoundaryRule {
  const ids = new Set(existing.map((rule) => rule.id))
  let index = existing.length + 1
  while (ids.has(`rule-${index}`)) index += 1
  return {
    id: `rule-${index}`,
    when_package: [],
    when_text_any: [],
    dismiss: { type: 'click', target: { by: 'text', value: '' } },
    max_per_run: 1,
  }
}

export function isInAppRule(rule: BoundaryRule, allowedPackages: string[]): boolean {
  const allowed = new Set(allowedPackages)
  return rule.when_package.some((pkg) => allowed.has(pkg))
}

export function boundaryRuleNeedsText(rule: BoundaryRule, allowedPackages: string[]): boolean {
  return isInAppRule(rule, allowedPackages) && rule.when_text_any.length === 0
}

export function boundaryRuleMissingFields(rule: BoundaryRule): boolean {
  return !rule.id.trim() || rule.when_package.length === 0
}

export function withDismissType(rule: BoundaryRule, type: BoundaryDismiss['type']): BoundaryDismiss {
  if (type === 'key') return { type: 'key', key: 'back' }
  const current = rule.dismiss.type === 'click' ? rule.dismiss.target : null
  return {
    type: 'click',
    target: { by: current?.by ?? 'text', value: current?.value ?? '' },
  }
}
