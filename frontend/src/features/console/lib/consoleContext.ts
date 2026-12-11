// 控制台运行编排器的注入入口：AppLayout 只创建一份 runner（跨路由不卸载），
// ConsolePage 及其子组件通过 inject 共享同一份运行状态（避免各自再起 WS）。
import { inject, provide, type InjectionKey } from 'vue'

import type { ConsoleRunner } from '../composables/useQueueRunner'

export const CONSOLE_RUNNER_KEY: InjectionKey<ConsoleRunner> = Symbol('autotest.console.runner')

export function provideConsoleRunner(runner: ConsoleRunner): void {
  provide(CONSOLE_RUNNER_KEY, runner)
}

export function useConsoleRunner(): ConsoleRunner {
  const runner = inject(CONSOLE_RUNNER_KEY)
  if (!runner) throw new Error('useConsoleRunner 必须在 ConsolePage 内使用')
  return runner
}
