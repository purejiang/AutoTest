import { ElMessage, ElMessageBox } from 'element-plus'
import { computed, toValue, type MaybeRefOrGetter } from 'vue'

import {
  useDebugRun,
  usePauseRun,
  useResumeRun,
  useStopRun,
  type DebugPayload,
} from '@/api/runs'

export type RunDebugAction = DebugPayload['action']

const STOP_CONFIRM_TEXT = '停止运行？正在执行的动作最多等待 5s 后强制中断。'

/** 运行控制（详情页 / 控制台监控共用）：mutation + 确认 + toast 只保留一份。 */
export function useRunActions(runId: MaybeRefOrGetter<number | undefined>) {
  const id = computed(() => toValue(runId))
  const pauseMutation = usePauseRun(id)
  const resumeMutation = useResumeRun(id)
  const stopMutation = useStopRun(id)
  const debugMutation = useDebugRun(id)

  function pause(): void {
    pauseMutation.mutate(undefined, { onSuccess: () => ElMessage.success('已请求暂停') })
  }

  function resume(): void {
    resumeMutation.mutate({ ack: true }, { onSuccess: () => ElMessage.success('已请求继续运行') })
  }

  async function stop(): Promise<void> {
    try {
      await ElMessageBox.confirm(STOP_CONFIRM_TEXT, '停止运行', {
        type: 'warning',
        confirmButtonText: '停止',
        cancelButtonText: '取消',
      })
    } catch {
      return
    }
    stopMutation.mutate(undefined, { onSuccess: () => ElMessage.success('已请求停止') })
  }

  function debug(action: RunDebugAction): void {
    debugMutation.mutate(
      { action },
      {
        onSuccess: () =>
          ElMessage.success(action === 'step' ? '已请求单步执行' : '已请求继续执行'),
      },
    )
  }

  return {
    pauseMutation,
    resumeMutation,
    stopMutation,
    debugMutation,
    pause,
    resume,
    stop,
    debug,
  }
}
