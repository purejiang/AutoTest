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
