import type { StepResult } from '@/types/api'
import { stepSubScriptContext } from '@/lib/format'

export interface LiveStepRow {
  key: string
  /** 用于高亮运行中：父/子节点 id 可能重名，子节点用 parent\0id 区分。 */
  matchKey: string
  id: string
  name: string
  type: string
  index: number
  result: StepResult | null
  depth: number
  subScriptName?: string
}

export interface SubScriptPlanStep {
  id: string
  name: string
  type: string
}

export interface SubScriptPlan {
  stepId: string
  scriptId: string
  scriptName: string
  steps: SubScriptPlanStep[]
}

export type SubScriptPlanMap = Map<string, SubScriptPlan>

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
      })
    }
    plans.set(stepId, {
      stepId,
      scriptId: typeof payload.script_id === 'string' ? payload.script_id : '',
      scriptName: typeof payload.script_name === 'string' ? payload.script_name : '',
      steps: planSteps,
    })
  }
  return plans
}

/** 父脚本节点 + 子脚本内部节点；子节点优先按 sub_script_started 计划展开，再合并结果。 */
export function buildLiveStepRows(
  scriptSteps: Array<{ id: string; name?: string; type: string }>,
  results: StepResult[],
  plans: SubScriptPlanMap = new Map(),
): LiveStepRow[] {
  const resultByStep = new Map<string, StepResult>()
  const childResults = new Map<string, StepResult[]>()
  const childResultByKey = new Map<string, StepResult>()
  for (const result of results) {
    const ctx = stepSubScriptContext(result)
    if (ctx) {
      const key = `${ctx.parentStepId}\u0000${result.step_id}`
      if (!childResultByKey.has(key)) childResultByKey.set(key, result)
      const list = childResults.get(ctx.parentStepId) ?? []
      list.push(result)
      childResults.set(ctx.parentStepId, list)
    } else if (!resultByStep.has(result.step_id)) {
      resultByStep.set(result.step_id, result)
    }
  }

  const rows: LiveStepRow[] = []
  const seen = new Set<number>()
  const visitedPlans = new Set<string>()

  function pushRow(
    input: { id: string; name: string; type: string; index: number; keyword: string; matchKey: string },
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
      result,
      depth,
      subScriptName,
    })
  }

  function visitPlan(parentStepId: string, depth: number, parentIndex: number): void {
    const plan = plans.get(parentStepId)
    // 子脚本节点 id 可能和父节点 id 重名（两个脚本都从 s1/s2 编号）；用 type + visited 防自递归。
    if (!plan || visitedPlans.has(parentStepId)) return
    visitedPlans.add(parentStepId)
    plan.steps.forEach((planStep, planIndex) => {
      const result = childResultByKey.get(`${parentStepId}\u0000${planStep.id}`) ?? null
      pushRow(
        {
          id: planStep.id,
          name: planStep.name,
          type: planStep.type,
          index: planIndex,
          keyword: `plan:${parentStepId}`,
          matchKey: `${parentStepId}\u0000${planStep.id}`,
        },
        result,
        depth,
        plan.scriptName,
      )
      // 嵌套 sub_script 的计划在它真正开始时才到达；到达后立即挂在当前节点下。
      if (planStep.type === 'sub_script' && plans.has(planStep.id)) {
        visitPlan(planStep.id, depth + 1, parentIndex)
      } else {
        for (const child of childResults.get(planStep.id) ?? []) {
          visitResult(child, depth + 1, parentIndex)
        }
      }
    })
  }

  function visitResult(
    result: StepResult,
    depth: number,
    index: number,
    subScriptName?: string,
  ): void {
    if (seen.has(result.id)) return
    const ctx = stepSubScriptContext(result)
    pushRow(
      {
        id: result.step_id,
        name: result.step_name || result.step_id,
        type: result.step_type,
        index: result.step_index ?? index,
        keyword: 'result',
        matchKey: ctx ? `${ctx.parentStepId}\u0000${result.step_id}` : result.step_id,
      },
      result,
      depth,
      subScriptName ?? ctx?.scriptName,
    )
    if (result.step_type === 'sub_script' && plans.has(result.step_id)) {
      visitPlan(result.step_id, depth + 1, index)
    } else {
      for (const child of childResults.get(result.step_id) ?? []) {
        visitResult(child, depth + 1, index, stepSubScriptContext(child)?.scriptName)
      }
    }
  }

  function visitScriptStep(
    step: { id: string; name?: string; type: string },
    index: number,
  ): void {
    const parentResult = resultByStep.get(step.id) ?? null
    pushRow(
      {
        id: step.id,
        name: step.name || step.id,
        type: step.type,
        index,
        keyword: 'script',
        matchKey: step.id,
      },
      parentResult,
      0,
    )
    if (plans.has(step.id)) {
      visitPlan(step.id, 1, index)
    } else {
      for (const child of childResults.get(step.id) ?? []) {
        visitResult(child, 1, index, stepSubScriptContext(child)?.scriptName)
      }
    }
  }

  if (scriptSteps.length > 0) {
    scriptSteps.forEach((step, index) => visitScriptStep(step, index))
  } else {
    for (const result of results) {
      if (stepSubScriptContext(result)) continue
      visitResult(result, 0, result.step_index ?? rows.length)
    }
  }
  // 计划里没有、但结果里有的节点（脚本被修改/旧运行）仍要展示，不能静默丢失。
  for (const result of results) {
    if (seen.has(result.id)) continue
    visitResult(result, 1, result.step_index ?? rows.length, stepSubScriptContext(result)?.scriptName)
  }
  return rows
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
