// 录制自定义节点的纯逻辑：草稿校验、StepNode 生成、追加到 to_script 生成的 ScriptData。
// 后端 to_script 不支持自定义节点（契约 §5 明确前端转换后 PUT 补节点），
// 所以这里只负责"生成 + 合并"，写回由页面用现有 PUT /api/scripts/{id} 完成。
import type { RecordingEvent, ScriptData, StepNode, Target } from '@/types/api'

export type CustomNodeType = 'assert' | 'click' | 'input' | 'wait' | 'screenshot'

export type CustomNodeTone = 'green' | 'blue' | 'amber' | 'violet' | 'gray'

export interface CustomNodeTypeMeta {
  type: CustomNodeType
  label: string
  tone: CustomNodeTone
  /** 目标输入框在弹窗里的标签。 */
  targetLabel: string
  targetHint: string
  targetRequired: boolean
}

export const CUSTOM_NODE_TYPE_LIST: readonly CustomNodeTypeMeta[] = [
  {
    type: 'assert',
    label: '断言 assert',
    tone: 'green',
    targetLabel: '断言目标',
    targetHint: '元素文本，如「会员」；生成 assert exists 节点。',
    targetRequired: true,
  },
  {
    type: 'click',
    label: '点击 click',
    tone: 'blue',
    targetLabel: '目标文本',
    targetHint: '按文本定位点击，如「登录」。',
    targetRequired: true,
  },
  {
    type: 'input',
    label: '输入 input',
    tone: 'amber',
    targetLabel: '输入文本',
    targetHint: '要输入到当前焦点输入框的文本。',
    targetRequired: true,
  },
  {
    type: 'wait',
    label: '等待 wait',
    tone: 'amber',
    targetLabel: '等待毫秒',
    targetHint: '固定等待时长，默认 1000ms；只填数字。',
    targetRequired: false,
  },
  {
    type: 'screenshot',
    label: '截图 screenshot',
    tone: 'violet',
    targetLabel: '截图名称（可选）',
    targetHint: '留空时使用默认命名。',
    targetRequired: false,
  },
]

export const CUSTOM_NODE_TYPE_META: Record<CustomNodeType, CustomNodeTypeMeta> = Object.fromEntries(
  CUSTOM_NODE_TYPE_LIST.map((meta) => [meta.type, meta]),
) as Record<CustomNodeType, CustomNodeTypeMeta>

export const CUSTOM_NODE_TYPES: readonly CustomNodeType[] = CUSTOM_NODE_TYPE_LIST.map((meta) => meta.type)

export interface CustomNodeDraft {
  /** 前端临时 id（c1、c2…），只用于列表 key / 编辑定位。 */
  id: string
  type: CustomNodeType
  name: string
  /** 断言/点击=文本，输入=输入文本，等待=毫秒，截图=名称。 */
  target: string
  /** 标记时最近的事件 seq；仅用于会话事件流里的插入位置。 */
  anchorSeq: number | null
}

export type SessionTimelineItem =
  | { kind: 'event'; event: RecordingEvent }
  | { kind: 'custom'; draft: CustomNodeDraft }

export function isCustomNodeType(value: unknown): value is CustomNodeType {
  return typeof value === 'string' && (CUSTOM_NODE_TYPES as readonly string[]).includes(value)
}

export function nextCustomNodeId(drafts: ReadonlyArray<CustomNodeDraft>): string {
  let max = 0
  for (const draft of drafts) {
    const match = /^c(\d+)$/.exec(draft.id)
    if (match) max = Math.max(max, Number(match[1]))
  }
  return `c${max + 1}`
}

export function createCustomNodeDraft(
  type: CustomNodeType = 'assert',
  drafts: ReadonlyArray<CustomNodeDraft> = [],
  anchorSeq: number | null = null,
): CustomNodeDraft {
  return { id: nextCustomNodeId(drafts), type, name: '', target: '', anchorSeq }
}

export function customNodeTypeLabel(type: CustomNodeType): string {
  return CUSTOM_NODE_TYPE_META[type]?.label ?? type
}

/** 单条草稿的校验错误；null = 合法。 */
export function validateCustomNode(draft: CustomNodeDraft): string | null {
  const meta = CUSTOM_NODE_TYPE_META[draft.type]
  if (!meta) return '未知节点类型'
  if (!draft.name.trim()) return '请填写节点名称'
  if (draft.name.trim().length > 100) return '节点名称不能超过 100 个字符'
  if (meta.targetRequired && !draft.target.trim()) return `请填写${meta.targetLabel}`
  if (draft.type === 'wait') {
    const value = draft.target.trim()
    if (value && (!Number.isFinite(Number(value)) || Number(value) < 0 || Number(value) > 600_000)) {
      return '等待时长需为 0–600000 之间的毫秒数'
    }
  }
  return null
}

export interface CustomNodeError {
  id: string
  message: string
}

/** 全部草稿的校验错误；空数组 = 可以提交。 */
export function validateCustomNodes(drafts: ReadonlyArray<CustomNodeDraft>): CustomNodeError[] {
  const errors: CustomNodeError[] = []
  const names = new Set<string>()
  for (const draft of drafts) {
    const message = validateCustomNode(draft)
    if (message) {
      errors.push({ id: draft.id, message })
      continue
    }
    const name = draft.name.trim()
    if (names.has(name)) {
      errors.push({ id: draft.id, message: `节点名称「${name}」重复` })
      continue
    }
    names.add(name)
  }
  return errors
}

/** 草稿目标 → 契约 Target；空目标返回 null。 */
export function buildCustomTarget(draft: CustomNodeDraft): Target | null {
  const value = draft.target.trim()
  if (!value) return null
  return { by: 'text', value }
}

function waitMs(draft: CustomNodeDraft): number {
  const value = Number(draft.target.trim())
  return Number.isFinite(value) && value >= 0 ? Math.min(600_000, Math.round(value)) : 1000
}

export function customNodeParams(draft: CustomNodeDraft): Record<string, unknown> {
  switch (draft.type) {
    case 'assert':
      return { kind: 'exists', target: buildCustomTarget(draft) }
    case 'click':
      return { target: buildCustomTarget(draft) }
    case 'input':
      return { text: draft.target.trim() }
    case 'wait':
      return { mode: 'sleep', ms: waitMs(draft) }
    case 'screenshot': {
      const name = draft.target.trim()
      return name ? { name } : {}
    }
    default:
      return {}
  }
}

export function customNodeDescription(draft: CustomNodeDraft): string {
  const target = draft.target.trim()
  switch (draft.type) {
    case 'assert':
      return `自定义节点：断言元素「${target}」存在（录制标记）`
    case 'click':
      return `自定义节点：点击文本「${target}」（录制标记）`
    case 'input':
      return `自定义节点：输入「${target}」（录制标记）`
    case 'wait':
      return `自定义节点：等待 ${waitMs(draft)}ms（录制标记）`
    case 'screenshot':
      return target ? `自定义节点：截图 ${target}（录制标记）` : '自定义节点：截图（录制标记）'
    default:
      return '自定义节点（录制标记）'
  }
}

/** 现有步骤里最大的数字 id（s12 → 12），没有则 0。 */
export function maxStepIdNumber(steps: ReadonlyArray<StepNode>): number {
  let max = 0
  for (const step of steps) {
    const match = /^s(\d+)$/.exec(String(step.id ?? ''))
    if (match) max = Math.max(max, Number(match[1]))
  }
  return max
}

export function buildCustomStep(draft: CustomNodeDraft, idNumber: number): StepNode {
  return {
    id: `s${idNumber}`,
    name: draft.name.trim() || customNodeTypeLabel(draft.type),
    type: draft.type,
    description: customNodeDescription(draft),
    enabled: true,
    when: null,
    timeout_ms: null,
    delay_before_ms: 0,
    delay_after_ms: 0,
    retry: null,
    on_fail: null,
    screenshot_on_fail: true,
    rerun_safety: draft.type === 'assert' ? 'stateful' : 'safe',
    tags: ['custom'],
    params: customNodeParams(draft),
  }
}

export interface MergeCustomNodesResult {
  data: ScriptData
  errors: CustomNodeError[]
  added: number
}

/**
 * 把自定义节点追加到 to_script 返回的 ScriptData 末尾。
 * 有非法草稿时保持原样并返回错误（调用方不要 PUT）。
 */
export function mergeCustomSteps(
  data: ScriptData | null | undefined,
  drafts: ReadonlyArray<CustomNodeDraft>,
): MergeCustomNodesResult {
  if (!data) return { data: { steps: [] } as unknown as ScriptData, errors: [{ id: '', message: '脚本数据缺失' }], added: 0 }
  const errors = validateCustomNodes(drafts)
  if (errors.length > 0) return { data, errors, added: 0 }
  if (drafts.length === 0) return { data, errors: [], added: 0 }

  let nextId = maxStepIdNumber(data.steps) + 1
  const steps = [...data.steps]
  for (const draft of drafts) {
    steps.push(buildCustomStep(draft, nextId))
    nextId += 1
  }
  return { data: { ...data, steps }, errors: [], added: drafts.length }
}

/**
 * 会话事件流：已发生事件按 seq 升序，自定义节点插到它的 anchorSeq 事件之后，
 * 同一 anchor 按草稿顺序排列。用于会话页右侧列表（事件 + CUSTOM 行一起滚动）。
 */
export function mergeSessionTimeline(
  events: ReadonlyArray<RecordingEvent>,
  drafts: ReadonlyArray<CustomNodeDraft>,
): SessionTimelineItem[] {
  const items: SessionTimelineItem[] = events
    .slice()
    .sort((a, b) => a.seq - b.seq)
    .map((event) => ({ kind: 'event', event }))
  const lastSeq = items.length > 0 ? events[events.length - 1]!.seq : 0
  const anchored = drafts
    .map((draft, index) => ({ draft, index }))
    .sort((a, b) => {
      const seqA = a.draft.anchorSeq ?? lastSeq
      const seqB = b.draft.anchorSeq ?? lastSeq
      if (seqA !== seqB) return seqA - seqB
      return a.index - b.index
    })
  for (const { draft } of anchored) {
    const anchor = draft.anchorSeq ?? lastSeq
    let insertAt = items.length
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index]!
      if (item.kind === 'event' && item.event.seq > anchor) {
        insertAt = index
        break
      }
    }
    items.splice(insertAt, 0, { kind: 'custom', draft })
  }
  return items
}