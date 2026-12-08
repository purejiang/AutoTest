import type { StepResult } from '@/types/api'
import { stepSubScriptContext, type SubScriptContext } from '@/lib/format'

/**
 * 节点父子关系不能只用 step_id：脚本各自从 s1、s2… 编号，不同脚本里的同名节点会串层。
 * 后端 `output.sub_script.parent_path` 给出从 root 起的 sub_script 节点链，用它做精确键；
 * 旧运行没有该字段时退回（depth-1, parent_step_id）。两种键都带前缀，避免和节点 id 撞车。
 */
const KEY_SEP = '\u0000'

function pathKey(path: string[]): string {
  return `p${KEY_SEP}${path.join(KEY_SEP)}`
}

function depthKey(level: number, stepId: string): string {
  return `d${KEY_SEP}${level}${KEY_SEP}${stepId}`
}

function legacyChildKey(level: number, parentStepId: string, stepId: string): string {
  return `c${KEY_SEP}${level}${KEY_SEP}${parentStepId}${KEY_SEP}${stepId}`
}

function contextOf(step: StepResult): SubScriptContext | null {
  return stepSubScriptContext(step)
}

/** 后端新运行会写 output.node_address；旧运行返回 null，由树层级回退计算。 */
function persistedAddress(step: StepResult): string | null {
  const raw = step.output?.node_address
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null
}

function addressOf(step: StepResult, parentAddress?: string | null): string {
  const stored = persistedAddress(step)
  if (stored) return stored
  const local = String((step.step_index ?? 0) + 1)
  return parentAddress ? `${parentAddress}-${local}` : local
}

/** 节点完整路径；root 节点为 [step_id]，旧运行（parent_path 缺失/不完整）返回 null。 */
function stepPath(step: StepResult): string[] | null {
  const context = contextOf(step)
  if (!context) return [step.step_id]
  if (context.parentPath.length !== context.depth) return null
  return [...context.parentPath, step.step_id]
}

/** 子节点在父节点下的查找键：路径键优先，depth 键兜底旧数据。 */
function childLookupKeys(path: string[] | null, level: number, stepId: string): string[] {
  return path ? [pathKey(path), depthKey(level, stepId)] : [depthKey(level, stepId)]
}

function groupPush(map: Map<string, StepResult[]>, key: string, step: StepResult): void {
  const list = map.get(key) ?? []
  list.push(step)
  map.set(key, list)
}

/** 按后端给出的归属信息把子节点登记到父节点键下；返回该节点自身可被查找的键。 */
function registerChild(
  children: Map<string, StepResult[]>,
  step: StepResult,
  context: SubScriptContext,
): { path: string[] | null; planResultKeys: string[] } {
  const path = stepPath(step)
  if (path) {
    groupPush(children, pathKey(path.slice(0, -1)), step)
    return { path, planResultKeys: [pathKey(path)] }
  }
  groupPush(children, depthKey(context.depth - 1, context.parentStepId), step)
  return {
    path,
    planResultKeys: [legacyChildKey(context.depth, context.parentStepId, step.step_id)],
  }
}

function childrenOf(
  children: Map<string, StepResult[]>,
  path: string[] | null,
  level: number,
  stepId: string,
): StepResult[] {
  for (const key of childLookupKeys(path, level, stepId)) {
    const list = children.get(key)
    if (list && list.length > 0) return list
  }
  return []
}

/** 运行详情「步骤进度」的行：子脚本内部节点按 depth 缩进。 */
export interface ResultStepRow extends StepResult {
  depth: number
  address: string
  subScriptName?: string
}

/**
 * 只根据 step_results 建树：父节点在前，子脚本内部节点紧跟父节点并缩进一层。
 * 旧运行没有 parent_path 时按 (depth-1, parent_step_id) 归组；孤儿行按自身 depth 展示。
 */
export function buildResultStepRows(steps: StepResult[]): ResultStepRow[] {
  const children = new Map<string, StepResult[]>()
  const roots: StepResult[] = []
  for (const step of steps) {
    const context = contextOf(step)
    if (!context) {
      roots.push(step)
      continue
    }
    registerChild(children, step, context)
  }

  const rows: ResultStepRow[] = []
  const seen = new Set<number>()

  function visit(step: StepResult, depth: number, parentAddress?: string | null): void {
    if (seen.has(step.id)) return
    seen.add(step.id)
    const context = contextOf(step)
    const address = addressOf(step, parentAddress)
    rows.push({ ...step, depth, address, subScriptName: context?.scriptName })
    for (const child of childrenOf(children, stepPath(step), depth, step.step_id)) {
      visit(child, depth + 1, address)
    }
  }

  for (const root of roots) visit(root, 0)
  // 父节点结果缺失（被裁剪/旧数据）时仍要展示，按自身深度落在对应层，父层优先。
  const orphans = steps
    .filter((step) => !seen.has(step.id))
    .map((step, index) => ({ step, index, depth: contextOf(step)?.depth ?? 0 }))
    .sort((a, b) => a.depth - b.depth || a.index - b.index)
  for (const orphan of orphans) visit(orphan.step, orphan.depth)
  return rows
}

export interface LiveStepRow {
  key: string
  /** 用于高亮运行中：父/子节点 id 可能重名，子节点用 parent\0id 区分。 */
  matchKey: string
  id: string
  name: string
  type: string
  index: number
  address: string
  result: StepResult | null
  depth: number
  subScriptName?: string
}

export interface SubScriptPlanStep {
  id: string
  name: string
  type: string
  /** 后端新增的运行内地址；旧事件没有时按计划序号回退计算。 */
  address?: string
}

export interface SubScriptPlan {
  stepId: string
  scriptId: string
  scriptName: string
  steps: SubScriptPlanStep[]
  /** 调用节点的完整路径；旧事件没有该字段时省略，只按 step_id 匹配。 */
  nodePath?: string[]
}

export type SubScriptPlanMap = Map<string, SubScriptPlan>

function planKey(plan: SubScriptPlan): string {
  return plan.nodePath && plan.nodePath.length > 0 ? pathKey(plan.nodePath) : plan.stepId
}

/** 计划按调用节点路径匹配，旧事件退回裸 step_id（单层脚本行为不变）。 */
function findPlan(plans: SubScriptPlanMap, path: string[] | null, stepId: string): SubScriptPlan | undefined {
  if (path) {
    const plan = plans.get(pathKey(path))
    if (plan) return plan
  }
  return plans.get(stepId)
}

/** 从运行事件里收集 `sub_script_started` 计划；进入子脚本后未执行的子节点也能先展示。 */
export function subScriptPlansFromEvents(
  events: Array<{ type?: string; payload?: Record<string, unknown> | null }>,
): SubScriptPlanMap {
  const plans: SubScriptPlanMap = new Map()
  for (const event of events) {
    if (event.type !== 'sub_script_started') continue
    const payload = event.payload
    if (!payload) continue
    const stepId = typeof payload.step_id === 'string' ? payload.step_id : ''
    const steps = payload.steps
    if (!stepId || !Array.isArray(steps)) continue
    const planSteps: SubScriptPlanStep[] = []
    for (const item of steps) {
      if (!item || typeof item !== 'object') continue
      const raw = item as Record<string, unknown>
      if (typeof raw.id !== 'string') continue
      planSteps.push({
        id: raw.id,
        name: typeof raw.name === 'string' ? raw.name : raw.id,
        type: typeof raw.type === 'string' ? raw.type : '',
        ...(typeof raw.address === 'string' && raw.address.trim()
          ? { address: raw.address.trim() }
          : {}),
      })
    }
    const rawPath = Array.isArray(payload.node_path) ? payload.node_path : []
    const nodePath = rawPath.filter((part): part is string => typeof part === 'string' && part.length > 0)
    const plan: SubScriptPlan = {
      stepId,
      scriptId: typeof payload.script_id === 'string' ? payload.script_id : '',
      scriptName: typeof payload.script_name === 'string' ? payload.script_name : '',
      steps: planSteps,
      ...(nodePath.length > 0 ? { nodePath } : {}),
    }
    plans.set(planKey(plan), plan)
  }
  return plans
}

/** 父脚本节点 + 子脚本内部节点；子节点优先按 sub_script_started 计划展开，再合并结果。 */
export function buildLiveStepRows(
  scriptSteps: Array<{ id: string; name?: string; type: string }>,
  results: StepResult[],
  plans: SubScriptPlanMap = new Map(),
): LiveStepRow[] {
  const rootResults = new Map<string, StepResult>()
  const children = new Map<string, StepResult[]>()
  const resultByKey = new Map<string, StepResult>()
  for (const result of results) {
    const context = contextOf(result)
    if (!context) {
      if (!rootResults.has(result.step_id)) rootResults.set(result.step_id, result)
      continue
    }
    const { planResultKeys } = registerChild(children, result, context)
    for (const key of planResultKeys) {
      if (!resultByKey.has(key)) resultByKey.set(key, result)
    }
  }

  const rows: LiveStepRow[] = []
  const seen = new Set<number>()
  const visitedPlans = new Set<string>()

  function pushRow(
    input: {
      id: string
      name: string
      type: string
      index: number
      address: string
      keyword: string
      matchKey: string
    },
    result: StepResult | null,
    depth: number,
    subScriptName?: string,
  ): void {
    if (result !== null) seen.add(result.id)
    rows.push({
      key: `${input.keyword}:${input.id}:${rows.length}`,
      matchKey: input.matchKey,
      id: input.id,
      name: input.name || input.id,
      type: input.type,
      index: input.index,
      address: input.address,
      result,
      depth,
      subScriptName,
    })
  }

  function resultForPlanStep(
    plan: SubScriptPlan,
    path: string[] | null,
    planStep: SubScriptPlanStep,
    depth: number,
  ): StepResult | null {
    if (path) {
      const result = resultByKey.get(pathKey([...path, planStep.id]))
      if (result) return result
    }
    return resultByKey.get(legacyChildKey(depth, plan.stepId, planStep.id)) ?? null
  }

  function visitPlan(
    plan: SubScriptPlan,
    depth: number,
    parentIndex: number,
    parentAddress: string,
  ): void {
    const key = planKey(plan)
    // 脚本自引用/同名节点兜底：同一计划只展开一次。
    if (visitedPlans.has(key)) return
    visitedPlans.add(key)
    const planPath = plan.nodePath && plan.nodePath.length > 0 ? plan.nodePath : null
    plan.steps.forEach((planStep, planIndex) => {
      const path = planPath ? [...planPath, planStep.id] : null
      const address = planStep.address ?? `${parentAddress}-${planIndex + 1}`
      pushRow(
        {
          id: planStep.id,
          name: planStep.name,
          type: planStep.type,
          index: planIndex,
          address,
          keyword: `plan:${key}`,
          matchKey: `${plan.stepId}${KEY_SEP}${planStep.id}`,
        },
        resultForPlanStep(plan, planPath, planStep, depth),
        depth,
        plan.scriptName,
      )
      // 嵌套 sub_script 的计划在它真正开始时才到达；到达后立即挂在当前节点下。
      const nestedPlan = planStep.type === 'sub_script' ? findPlan(plans, path, planStep.id) : undefined
      if (nestedPlan) {
        visitPlan(nestedPlan, depth + 1, parentIndex, address)
        return
      }
      for (const child of childrenOf(children, path, depth, planStep.id)) {
        visitResult(child, depth + 1, parentIndex, address)
      }
    })
  }

  function visitResult(
    result: StepResult,
    depth: number,
    index: number,
    parentAddress?: string | null,
    subScriptName?: string,
  ): void {
    if (seen.has(result.id)) return
    const context = contextOf(result)
    const path = stepPath(result)
    const address = addressOf(result, parentAddress)
    pushRow(
      {
        id: result.step_id,
        name: result.step_name || result.step_id,
        type: result.step_type,
        index: result.step_index ?? index,
        address,
        keyword: 'result',
        matchKey: context ? `${context.parentStepId}${KEY_SEP}${result.step_id}` : result.step_id,
      },
      result,
      depth,
      subScriptName ?? context?.scriptName,
    )
    const plan = result.step_type === 'sub_script' ? findPlan(plans, path, result.step_id) : undefined
    if (plan) {
      visitPlan(plan, depth + 1, index, address)
      return
    }
    for (const child of childrenOf(children, path, depth, result.step_id)) {
      visitResult(child, depth + 1, index, address)
    }
  }

  function visitScriptStep(step: { id: string; name?: string; type: string }, index: number): void {
    const rootResult = rootResults.get(step.id) ?? null
    // root 节点以脚本里的位置为准（result.step_index 在测试/旧数据里可能不可靠），
    // 只有后端已写 node_address 时才优先用它。
    const address = (rootResult ? persistedAddress(rootResult) : null) ?? String(index + 1)
    pushRow(
      {
        id: step.id,
        name: step.name || step.id,
        type: step.type,
        index,
        address,
        keyword: 'script',
        matchKey: step.id,
      },
      rootResult,
      0,
    )
    const plan = findPlan(plans, [step.id], step.id)
    if (plan) {
      visitPlan(plan, 1, index, address)
      return
    }
    for (const child of childrenOf(children, [step.id], 0, step.id)) {
      visitResult(child, 1, index, address)
    }
  }

  if (scriptSteps.length > 0) {
    scriptSteps.forEach((step, index) => visitScriptStep(step, index))
  } else {
    for (const result of results) {
      if (contextOf(result)) continue
      visitResult(result, 0, result.step_index ?? rows.length, null)
    }
  }
  // 计划里没有、但结果里有的节点（脚本被修改/旧运行）仍要展示，不能静默丢失。
  for (const result of results) {
    if (seen.has(result.id)) continue
    visitResult(result, contextOf(result)?.depth ?? 0, result.step_index ?? rows.length)
  }
  return rows
}


/** 控制台左栏用的树节点：把 buildLiveStepRows 的平铺 depth 行还原成嵌套结构。 */
export interface LiveStepGroup {
  row: LiveStepRow
  children: LiveStepGroup[]
  /** 祖先 sub_script 容器 key（用于“祖先折叠时隐藏自己”）。 */
  ancestors: string[]
}

/**
 * 按 depth 还原层级树。行本身仍是先序顺序；只把 depth 更深的后续行挂到最近的
 * 上一层节点下。折叠只对 type=sub_script 且有子节点的组生效，其他行照常展示。
 */
export function groupLiveStepRows(rows: LiveStepRow[]): LiveStepGroup[] {
  const roots: LiveStepGroup[] = []
  const stack: LiveStepGroup[] = []
  for (const row of rows) {
    while (stack.length > 0 && stack[stack.length - 1]!.row.depth >= row.depth) {
      stack.pop()
    }
    const parent = stack[stack.length - 1]
    const ancestors = parent
      ? [...parent.ancestors, ...(parent.row.type === 'sub_script' ? [parent.row.key] : [])]
      : []
    const group: LiveStepGroup = { row, children: [], ancestors }
    if (parent) parent.children.push(group)
    else roots.push(group)
    stack.push(group)
  }
  return roots
}

/** 进度只数“可执行叶子节点”：非 sub_script 的主节点 + 子脚本内部节点；容器节点不计。 */
export function leafProgress(
  rows: LiveStepRow[],
  status?: string | null,
): { current: number; total: number; percent: number } {
  const leaves = rows.filter((row) => row.type !== 'sub_script')
  const total = leaves.length
  if (total <= 0) return { current: 0, total: 0, percent: 0 }
  const done = leaves.filter(
    (row) => row.result !== null && ['passed', 'failed', 'error', 'skipped'].includes(row.result.status),
  ).length
  if (status === 'succeeded') return { current: total, total, percent: 100 }
  return { current: Math.min(done, total), total, percent: Math.min(100, Math.round((done / total) * 100)) }
}
