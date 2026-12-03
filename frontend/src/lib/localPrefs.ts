// 本机界面偏好（localStorage，不写后端配置）。
// - 设置页负责渲染这些开关；
// - 各 feature 消费同一个 key（设置页/页面行为不会出现两套状态）；
// - 默认值集中在这里，避免各处 fallback 漂移。
export const LOCAL_PREF_KEYS = {
  /** 表格紧凑模式：行高从 48px 收到 40px。 */
  compactTable: 'autotest.ui.compact-table',
  /** 控制台右栏默认展开到「自动控制」。 */
  rightPanelExpanded: 'autotest.ui.right-panel-expanded',
  /** 启动时自动选中上次使用的设备。 */
  autoConnectLast: 'autotest.ui.auto-connect-last',
  /** 运行中关闭页面前二次确认。 */
  confirmBeforeLeave: 'autotest.ui.confirm-before-leave',
} as const

export type LocalPrefName = keyof typeof LOCAL_PREF_KEYS

export const LOCAL_PREF_DEFAULTS: Record<LocalPrefName, boolean> = {
  compactTable: false,
  rightPanelExpanded: false,
  autoConnectLast: true,
  confirmBeforeLeave: true,
}

/** 上次使用的设备 serial（自动连接用；navigator 之外不写后端）。 */
export const LAST_DEVICE_STORAGE_KEY = 'autotest.console.last-device'
