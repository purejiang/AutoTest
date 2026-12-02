import { computed, toValue, type MaybeRefOrGetter } from 'vue'

import type { RunEvent, StepNode, StepResult } from '@/types/api'
import { buildLiveStepRows, subScriptPlansFromEvents, type LiveStepRow } from '@/lib/runSteps'

/** 运行详情/监控共用的行构建：脚本计划 + 结果 + 子脚本计划事件。 */
export function useRunStepRows(
  scriptSteps: MaybeRefOrGetter<StepNode[] | null | undefined>,
  results: MaybeRefOrGetter<StepResult[] | null | undefined>,
  events: MaybeRefOrGetter<RunEvent[] | null | undefined>,
) {
  const plans = computed(() => subScriptPlansFromEvents(toValue(events) ?? []))
  const rows = computed<LiveStepRow[]>(() =>
    buildLiveStepRows(toValue(scriptSteps) ?? [], toValue(results) ?? [], plans.value),
  )
  return { plans, rows }
}
