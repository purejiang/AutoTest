// 命令面板的纯逻辑：命令定义、过滤、键盘索引。
// 组件只负责渲染/焦点/路由，规则都在这里，便于单测。
import type { SignalIconName } from './icons'

export type PaletteGroup = '导航' | '外观' | '脚本'

export type PaletteAction = { kind: 'navigate'; path: string } | { kind: 'theme' }

export interface PaletteCommand {
  id: string
  group: PaletteGroup
  label: string
  hint?: string
  icon: SignalIconName
  /** 参与搜索的补充词（英文名/同义词） */
  keywords?: string[]
  action: PaletteAction
}

/** 固定命令：4 个页面 + 主题切换。脚本命令由组件按搜索结果显示。 */
export const NAV_COMMANDS: readonly PaletteCommand[] = [
  {
    id: 'nav-console',
    group: '导航',
    label: '控制台',
    icon: 'console',
    keywords: ['console', '设备', '镜像', 'device'],
    action: { kind: 'navigate', path: '/console' },
  },
  {
    id: 'nav-scripts',
    group: '导航',
    label: '脚本列表',
    icon: 'script',
    keywords: ['scripts', '运行记录', '运行'],
    action: { kind: 'navigate', path: '/scripts' },
  },
  {
    id: 'nav-recorder',
    group: '导航',
    label: '录制草稿',
    icon: 'record',
    keywords: ['recorder', '录制', '回放'],
    action: { kind: 'navigate', path: '/recorder' },
  },
  {
    id: 'nav-settings',
    group: '导航',
    label: '设置',
    icon: 'settings',
    keywords: ['settings', '配置', '关于', '应用组件', '工具链'],
    action: { kind: 'navigate', path: '/settings' },
  },
  {
    id: 'theme-toggle',
    group: '外观',
    label: '切换浅色 / 深色',
    icon: 'moon',
    keywords: ['theme', 'dark', 'light', '主题', '深色', '浅色'],
    action: { kind: 'theme' },
  },
]

function normalize(value: string): string {
  return value.trim().toLocaleLowerCase()
}

/** 空查询返回全部；否则按 label + keywords 做包含匹配（不区分大小写）。 */
export function filterCommands(
  commands: readonly PaletteCommand[],
  query: string,
): PaletteCommand[] {
  const text = normalize(query)
  if (!text) return [...commands]
  return commands.filter((command) => {
    if (normalize(command.label).includes(text)) return true
    return (command.keywords ?? []).some((keyword) => normalize(keyword).includes(text))
  })
}

/** 循环移动选中项；列表为空返回 -1，越界先归零（不额外位移）。 */
export function stepIndex(length: number, current: number, delta: number): number {
  if (length <= 0) return -1
  if (current < 0 || current >= length) return 0
  return (current + delta + length) % length
}

export interface PaletteGroupView {
  name: PaletteGroup
  items: PaletteCommand[]
}

/** 按「导航 → 外观 → 脚本」的固定顺序分组；没有内容的组不出现。 */
export function groupCommands(commands: readonly PaletteCommand[]): PaletteGroupView[] {
  const order: PaletteGroup[] = ['导航', '外观', '脚本']
  return order.flatMap((name) => {
    const items = commands.filter((command) => command.group === name)
    return items.length > 0 ? [{ name, items }] : []
  })
}
