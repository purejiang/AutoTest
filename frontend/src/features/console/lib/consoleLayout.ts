// 控制台三栏宽度：上下限、边界夹取与默认宽度（与 console.css 的断点保持一致）。
// 纯函数，方便单测；实际拖拽 / 持久化见 composables/useConsoleResize.ts。

export const CONSOLE_LEFT_MIN = 180
export const CONSOLE_LEFT_MAX = 420
export const CONSOLE_RIGHT_MIN = 280
export const CONSOLE_RIGHT_MAX = 620
export const CONSOLE_STAGE_MIN = 360

export const CONSOLE_WIDTH_STORAGE_KEYS = {
  left: 'autotest.console.left-width',
  right: 'autotest.console.right-width',
} as const

export interface WidthLimits {
  min: number
  max: number
}

export function defaultConsoleWidths(viewportWidth: number): { left: number; right: number } {
  if (viewportWidth <= 1240) return { left: 206, right: 330 }
  if (viewportWidth <= 1440) return { left: 218, right: 352 }
  return { left: 236, right: 384 }
}

/** 左栏宽度上下限：至少给中间镜像台保留 CONSOLE_STAGE_MIN，右栏保持当前宽度。 */
export function leftWidthLimits(containerWidth: number, rightWidth: number): WidthLimits {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) {
    return { min: CONSOLE_LEFT_MIN, max: CONSOLE_LEFT_MAX }
  }
  const available = containerWidth - rightWidth - CONSOLE_STAGE_MIN
  return {
    min: CONSOLE_LEFT_MIN,
    max: Math.max(CONSOLE_LEFT_MIN, Math.min(CONSOLE_LEFT_MAX, Math.floor(available))),
  }
}

/** 右栏宽度上下限：≤1080 时左栏隐藏（leftVisible=false），不再为左栏预留空间。 */
export function rightWidthLimits(
  containerWidth: number,
  leftWidth: number,
  leftVisible: boolean,
): WidthLimits {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) {
    return { min: CONSOLE_RIGHT_MIN, max: CONSOLE_RIGHT_MAX }
  }
  const reserved = leftVisible ? leftWidth : 0
  const available = containerWidth - reserved - CONSOLE_STAGE_MIN
  return {
    min: CONSOLE_RIGHT_MIN,
    max: Math.max(CONSOLE_RIGHT_MIN, Math.min(CONSOLE_RIGHT_MAX, Math.floor(available))),
  }
}

export function clampWidth(value: number, limits: WidthLimits): number {
  if (!Number.isFinite(value)) return limits.min
  return Math.round(Math.min(limits.max, Math.max(limits.min, value)))
}

export function parseStoredWidth(value: string | null): number | null {
  if (!value) return null
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) return null
  return Math.round(parsed)
}
