// 定位方式切换逻辑：只有「单主目标」的节点把切换按钮放在卡片头右侧，
// 手势起点/终点、输入的可选目标在各自行内切换。纯逻辑，NodeForm 与单测共用。
import type { StepNode, Target } from '@/types/api'

function paramsOf(node: StepNode): Record<string, unknown> {
  return (node.params ?? {}) as Record<string, unknown>
}

/**
 * 主目标是否由卡片头渲染定位方式切换（决定 ParamsEditor 里的 TargetEditor 是否隐藏行内切换）。
 * - click / long_click：唯一目标；
 * - wait：只有「等待元素」模式有目标；
 * - assert：只有目标类断言（存在/不存在/文本包含）有目标；
 * - 其它（swipe/drag/input）在字段行内切换。
 */
export function hasPrimaryTarget(node: StepNode): boolean {
  switch (node.type) {
    case 'click':
    case 'long_click':
      return true
    case 'wait':
      return String(paramsOf(node).mode ?? 'sleep') === 'until'
    case 'assert': {
      const kind = String(paramsOf(node).kind ?? 'exists')
      return kind === 'exists' || kind === 'not_exists' || kind === 'text_contains'
    }
    default:
      return false
  }
}

/** 主目标对象；没有或数据不完整时返回 null。 */
export function primaryTargetOf(node: StepNode): Target | null {
  if (!hasPrimaryTarget(node)) return null
  const raw = paramsOf(node).target
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Target) : null
}
