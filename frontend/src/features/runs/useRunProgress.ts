import { computed, toValue, type MaybeRefOrGetter } from 'vue'

import { runProgressTone, runTerminalTitle } from '@/lib/runStatus'
import { leafProgress, type LiveStepRow } from '@/lib/runSteps'

export interface RunProgressCounts {
  passed: number
  failed: number
  handled: number
}

/** 运行详情/监控共用的进度、计数与终态标题。 */
export function useRunProgress(
  rows: MaybeRefOrGetter<LiveStepRow[]>,
  status: MaybeRefOrGetter<string | null | undefined>,
  fallbackTotal: MaybeRefOrGetter<number | null | undefined> = 0,
) {
  const progress = computed(() => leafProgress(toValue(rows) ?? [], toValue(status) ?? ''))
  const totalSteps = computed(() => progress.value.total || Number(toValue(fallbackTotal) || 0))
  const currentIndex = computed(() => progress.value.current)
  const percent = computed(() => progress.value.percent)
  const progressTone = computed(() => runProgressTone(toValue(status)))
  const terminalTitle = computed(() => runTerminalTitle(toValue(status)))

  const counts = computed<RunProgressCounts>(() => {
    // 进度按“可执行叶子节点”统计（子脚本容器不计）；计数与进度保持一致。
    const leaves = (toValue(rows) ?? []).filter((row) => row.type !== 'sub_script')
    const passed = leaves.filter((row) => row.result?.status === 'passed').length
    const failedRows = leaves.filter(
      (row) => row.result?.status === 'failed' || row.result?.status === 'error',
    )
    return {
      passed,
      failed: failedRows.length,
      handled: failedRows.filter((row) => row.result?.error?.handled).length,
    }
  })

  return { totalSteps, currentIndex, percent, progressTone, terminalTitle, counts }
}
