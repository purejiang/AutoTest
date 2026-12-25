// 设置页分组与 URL ?tab= 兼容映射（纯逻辑，无 Vue 依赖）。
//
// v0.3 把原来的「通用 / 工具链 / 执行 / 存储 / 关于」并成五组：
// execution → mirror、toolchain → tools、storage → data；旧深链仍可用，
// 页面会把旧 key 规范化（router.replace）成新 key。
// v0.5.0 把录制与采集从「镜像与性能」拆成独立分组「录制与采集」；旧的 execution
// 采集入口继续可用，统一落到 capture。
// 当前七组：通用 / 脚本与运行 / 镜像与显示 / 录制与采集 / 应用组件 / 数据 / 关于。
// 「脚本与运行」用新 key engine（不能复用 execution，它已映射到 capture）。

export const SETTINGS_TABS = [
  { key: 'general', label: '通用' },
  { key: 'engine', label: '脚本与运行' },
  { key: 'mirror', label: '镜像与显示' },
  { key: 'capture', label: '录制与采集' },
  { key: 'tools', label: '应用组件' },
  { key: 'data', label: '数据' },
  { key: 'about', label: '关于' },
] as const

export type SettingsTab = (typeof SETTINGS_TABS)[number]['key']

/** v0.2 旧 tab key → 当前 key；execution 是旧采集入口，拆分后落到 capture。 */
export const LEGACY_TAB_ALIASES: Record<string, SettingsTab> = {
  execution: 'capture',
  toolchain: 'tools',
  storage: 'data',
}

export function isSettingsTab(value: unknown): value is SettingsTab {
  return typeof value === 'string' && SETTINGS_TABS.some((tab) => tab.key === value)
}

/**
 * 旧 key 需要重写 URL 时返回新 key；已经是新 key（或非法/缺省值）返回 null，
 * 避免每次渲染都 router.replace 同一地址。
 */
export function canonicalTabOf(value: unknown): SettingsTab | null {
  if (typeof value !== 'string') return null
  return LEGACY_TAB_ALIASES[value] ?? null
}

/** 任何输入都归一到一个合法 tab：新 key 原样返回，旧 key 映射，其余回「通用」。 */
export function resolveSettingsTab(value: unknown): SettingsTab {
  if (isSettingsTab(value)) return value
  return canonicalTabOf(value) ?? 'general'
}
