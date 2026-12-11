// 定位方式纯逻辑（元素定位 / 坐标定位）：脚本编辑器与拾取弹窗共用。
// 只依赖 types/api 与 lib/labels，不依赖任何 feature，避免 scripts ↔ devices 互相引用。
import type { Target, TargetBy } from '@/types/api'

import { bilingual } from './labels'

/** 定位方式两档：元素定位按属性找节点；坐标定位按屏幕坐标点。 */
export type LocatorMode = 'element' | 'point'

/** 元素定位可选的 6 个属性（坐标不是 by 的取值，所以不含 point）。 */
export const TARGET_BY_OPTIONS: ReadonlyArray<{ value: TargetBy; label: string }> = [
  { value: 'text', label: bilingual('text', '文本') },
  { value: 'text_contains', label: bilingual('text_contains', '文本包含') },
  { value: 'resource_id', label: bilingual('resource_id', '资源 ID') },
  { value: 'content_desc', label: bilingual('content_desc', '内容描述') },
  { value: 'class_name', label: bilingual('class_name', '类名') },
  { value: 'xpath', label: bilingual('xpath', 'XPath 表达式') },
]

/** 拾取弹窗元素模式可回填的属性候选（层级节点至少能给出这三个之一）。 */
export const PICK_ATTR_OPTIONS: ReadonlyArray<{
  value: 'text' | 'content_desc' | 'resource_id'
  label: string
}> = [
  { value: 'text', label: bilingual('text', '文本') },
  { value: 'content_desc', label: bilingual('content_desc', '内容描述') },
  { value: 'resource_id', label: bilingual('resource_id', '资源 ID') },
]

const POINT_LABEL = bilingual('point', '坐标点')

/** by → 展示文案；未知值原样返回，避免历史脚本里的脏值显示成空白。 */
export function targetByLabel(by: TargetBy | string): string {
  if (by === 'point') return POINT_LABEL
  const option = TARGET_BY_OPTIONS.find((item) => item.value === by)
  return option ? option.label : String(by)
}

/** 当前 target 属于哪一档定位方式；空目标按元素定位（新建默认 by=text）。 */
export function locatorModeOf(target: Target | null | undefined): LocatorMode {
  return target?.by === 'point' ? 'point' : 'element'
}

export function isPointTarget(target: Target | null | undefined): boolean {
  return locatorModeOf(target) === 'point'
}

/**
 * 切换定位方式，语义逐字复刻 TargetEditor.changeBy：
 * - 元素 → 坐标：保留 value/index/source_screen，缺省 x/y 补 0；
 * - 坐标 → 元素：删除 source_screen，保留 x/y，value 置空串、index 保留、by 回 'text'；
 * - 同档切换：只做浅拷贝（不丢任何字段）。
 * 传 null/undefined 时按空元素目标 { by: 'text', value: '', index: 0 } 再按 mode 转换。
 */
export function withLocatorMode(target: Target | null | undefined, mode: LocatorMode): Target {
  const current: Target = target ?? { by: 'text', value: '', index: 0 }
  if (mode === 'point') {
    return { ...current, by: 'point', x: current.x ?? 0, y: current.y ?? 0 }
  }
  if (current.by !== 'point') return { ...current }
  const { source_screen: _sourceScreen, ...rest } = current
  return { ...rest, by: 'text', value: '', index: current.index ?? 0 }
}
