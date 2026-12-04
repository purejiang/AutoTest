// 控制台运行参数相关的纯函数：是否需要运行参数弹窗、必填校验、队列项参数摘要。
// 复用 lib/scriptVars 的三层变量规则；不引入后端新字段。
import type { Script } from '@/types/api'
import {
  collectUsedVariables,
  declaredVariables,
  loadRememberedRunVars,
  missingVariables,
} from '@/lib/scriptVars'

/** 脚本声明的固定参数表（变量名 -> 默认值）。 */
export function scriptVariableDefaults(script: Script | null | undefined): Record<string, string> {
  return declaredVariables(script?.data?.variables)
}

/** 必填参数名。 */
export function requiredVariableNames(script: Script | null | undefined): string[] {
  return [...(script?.data?.required_variables ?? [])]
}

/** 脚本里用到但没声明的变量（运行前必须先在脚本设置里补声明）。 */
export function undeclaredVariables(script: Script | null | undefined): string[] {
  return missingVariables(scriptVariableDefaults(script), collectUsedVariables(script?.data?.steps ?? []))
}

/**
 * 是否需要先弹「运行参数」：
 * 有声明变量 / 有未声明变量 / 有上次记住的覆盖。
 */
export function scriptNeedsRunParams(script: Script | null | undefined): boolean {
  if (!script) return false
  const defaults = scriptVariableDefaults(script)
  const used = collectUsedVariables(script.data?.steps ?? [])
  const missing = missingVariables(defaults, used)
  const remembered = loadRememberedRunVars(script.id)
  return Object.keys(defaults).length > 0 || missing.length > 0 || Object.keys(remembered).length > 0
}

/** 队列项运行前的参数问题（空数组 = 可运行）。 */
export function queueItemParameterIssues(
  script: Script | null | undefined,
  overrides: Record<string, string>,
): string[] {
  if (!script) return []
  const issues: string[] = []
  const defaults = scriptVariableDefaults(script)
  const missing = missingVariables(defaults, collectUsedVariables(script.data?.steps ?? []))
  if (missing.length > 0) issues.push(`用到但未声明：${missing.join('、')}`)
  const emptyRequired = requiredVariableNames(script).filter((name) => {
    const value = name in overrides ? overrides[name] : (defaults[name] ?? '')
    return String(value).trim() === ''
  })
  if (emptyRequired.length > 0) issues.push(`必填为空：${emptyRequired.join('、')}`)
  return issues
}

/** 变量值的展示形态（secret 不脱敏时也至少截断，避免撑破面板）。 */
export function displayVariableValue(value: string, maxLength = 18): string {
  const text = String(value ?? '')
  if (!text) return '（空）'
  if (text.length <= maxLength) return text
  return `${text.slice(0, maxLength)}…`
}

// ---------------------------------------------------------------- 队列必填参数预检
// 规则（任务卡）：只对脚本声明的 required_variables 生效；某个必填变量在
// 「队列项覆盖值」与「脚本默认值」里都为空字符串 → 记为缺失；不解析根变量，
// 也不拦可选变量（根变量参与后端 effective 校验，前端不伪造结果）。

export interface QueueParamItemLike {
  uid: string
  scriptId: string
  scriptName: string
  variables: Record<string, string>
}

export interface QueueParamGap {
  uid: string
  scriptId: string
  scriptName: string
  /** 脚本声明的必填变量（保持脚本里的顺序）。 */
  required: string[]
  /** 其中真正缺失的变量（覆盖与默认值都为空）。 */
  missing: string[]
  /** 脚本声明的全部变量默认值（弹窗展示/编辑用）。 */
  defaults: Record<string, string>
  /** 队列项当前的覆盖值。 */
  overrides: Record<string, string>
}

/** 合并脚本默认值与队列覆盖：覆盖优先，未声明的覆盖键也保留（后端会校验）。 */
export function mergeScriptVariables(
  defaults: Record<string, string>,
  overrides: Record<string, string>,
): Record<string, string> {
  const merged: Record<string, string> = { ...overrides }
  for (const [name, value] of Object.entries(defaults)) {
    if (!(name in merged)) merged[name] = value
  }
  return merged
}

/**
 * 必填变量里「覆盖值与脚本默认值都为空」的名字。
 * 注意：只做原始字符串判空（`{{root.x}}` 也算非空，最终是否可解析由后端 effective 校验）。
 */
export function missingRequiredVariables(
  script: Script | null | undefined,
  overrides: Record<string, string>,
): string[] {
  if (!script) return []
  const defaults = scriptVariableDefaults(script)
  return requiredVariableNames(script).filter((name) => {
    const raw = name in overrides ? overrides[name] : (defaults[name] ?? '')
    return String(raw ?? '').trim() === ''
  })
}

/**
 * 计算整个队列的必填缺口：只返回有缺口的项，顺序与队列一致。
 * 找不到脚本详情（已删除/超出列表范围且拉取失败）的项跳过，交给运行时后端报错。
 */
export function queueParamGaps(
  items: ReadonlyArray<QueueParamItemLike>,
  scripts: ReadonlyMap<string, Script | null | undefined>,
): QueueParamGap[] {
  const gaps: QueueParamGap[] = []
  for (const item of items) {
    const script = scripts.get(item.scriptId)
    if (!script) continue
    const missing = missingRequiredVariables(script, item.variables)
    if (missing.length === 0) continue
    gaps.push({
      uid: item.uid,
      scriptId: item.scriptId,
      scriptName: item.scriptName || script.name || script.id,
      required: requiredVariableNames(script),
      missing,
      defaults: scriptVariableDefaults(script),
      overrides: { ...item.variables },
    })
  }
  return gaps
}

/** 弹窗保存：保留原覆盖，只写入本次非空填写（避免把空值/默认值固化成覆盖）。 */
export function mergeQueueParamDraft(
  existing: Record<string, string>,
  draft: Record<string, string>,
): Record<string, string> {
  const merged: Record<string, string> = { ...existing }
  for (const [name, value] of Object.entries(draft)) {
    const text = String(value ?? '').trim()
    if (text) merged[name] = text
  }
  return merged
}

/** 弹窗主按钮禁用判断：返回仍未补齐的必填变量名。 */
export function draftStillMissing(
  gap: QueueParamGap,
  draft: Record<string, string>,
): string[] {
  return gap.missing.filter((name) => {
    const value = name in draft ? draft[name] : (gap.overrides[name] ?? gap.defaults[name] ?? '')
    return String(value ?? '').trim() === ''
  })
}
