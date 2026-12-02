import { describe, expect, it } from 'vitest'
import { ref } from 'vue'

import type { LiveStepRow } from '@/lib/runSteps'

import { useRunProgress } from './useRunProgress'

function row(partial: Partial<LiveStepRow> & Pick<LiveStepRow, 'id' | 'type'>): LiveStepRow {
  return {
    key: partial.id,
    matchKey: partial.id,
    name: partial.id,
    index: 0,
    address: partial.address ?? '1',
    result: null,
    depth: 0,
    ...partial,
  }
}

describe('useRunProgress', () => {
  it('partial 终态使用黄色，并统计已忽略失败', () => {
    const rows = ref<LiveStepRow[]>([
      row({
        id: 's1',
        type: 'click',
        result: {
          id: 1,
          step_id: 's1',
          step_name: '点击',
          step_type: 'click',
          status: 'failed',
          error: { code: 'STEP_TIMEOUT', message: 'timeout', handled: true },
        } as LiveStepRow['result'],
      }),
      row({ id: 's2', type: 'click', result: null }),
    ])
    const status = ref('partial')
    const { counts, progressTone, terminalTitle, totalSteps, currentIndex } = useRunProgress(
      rows,
      status,
      0,
    )

    expect(progressTone.value).toBe('amber')
    expect(terminalTitle.value).toBe('部分通过')
    expect(counts.value).toEqual({ passed: 0, failed: 1, handled: 1 })
    expect(totalSteps.value).toBe(2)
    expect(currentIndex.value).toBe(1)
  })
})
