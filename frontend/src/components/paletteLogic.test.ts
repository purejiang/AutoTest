import { describe, expect, it } from 'vitest'

import {
  filterCommands,
  groupCommands,
  stepIndex,
  NAV_COMMANDS,
  type PaletteCommand,
} from './commandPalette'

const scriptCommand: PaletteCommand = {
  id: 'script-s1',
  group: '脚本',
  label: '登录冒烟',
  hint: '8 节点',
  icon: 'script',
  action: { kind: 'navigate', path: '/scripts/s1' },
}

describe('commandPalette helpers', () => {
  it('filters commands by label and keywords, case-insensitively', () => {
    expect(filterCommands(NAV_COMMANDS, '')).toHaveLength(NAV_COMMANDS.length)
    expect(filterCommands(NAV_COMMANDS, '设置').map((item) => item.id)).toEqual(['nav-settings'])
    expect(filterCommands(NAV_COMMANDS, 'THEME').map((item) => item.id)).toEqual(['theme-toggle'])
    expect(filterCommands(NAV_COMMANDS, '运行').map((item) => item.id)).toEqual(['nav-scripts'])
    expect(filterCommands(NAV_COMMANDS, '不存在的命令')).toEqual([])
  })

  it('includes script commands in filtering', () => {
    expect(filterCommands([...NAV_COMMANDS, scriptCommand], '登录').map((item) => item.id)).toEqual([
      'script-s1',
    ])
  })

  it('wraps the active index both ways', () => {
    expect(stepIndex(5, 0, -1)).toBe(4)
    expect(stepIndex(5, 4, 1)).toBe(0)
    expect(stepIndex(5, 1, 1)).toBe(2)
    expect(stepIndex(0, 0, 1)).toBe(-1)
    expect(stepIndex(5, 99, 1)).toBe(0)
  })

  it('groups in the fixed navigation / appearance / script order', () => {
    const groups = groupCommands([...NAV_COMMANDS, scriptCommand])
    expect(groups.map((group) => group.name)).toEqual(['导航', '外观', '脚本'])
    expect(groups[2].items[0].id).toBe('script-s1')
    expect(groupCommands([scriptCommand]).map((group) => group.name)).toEqual(['脚本'])
    expect(groupCommands([])).toEqual([])
  })
})
