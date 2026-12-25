import { describe, expect, it } from 'vitest'

import { canonicalTabOf, isSettingsTab, LEGACY_TAB_ALIASES, resolveSettingsTab, SETTINGS_TABS } from './settingsTabs'

describe('settingsTabs', () => {
  it('七分组按顺序固定，且 key 都是合法 tab', () => {
    expect(SETTINGS_TABS.map((tab) => tab.key)).toEqual([
      'general',
      'engine',
      'mirror',
      'capture',
      'tools',
      'data',
      'about',
    ])
    expect(SETTINGS_TABS.map((tab) => tab.label)).toEqual([
      '通用',
      '脚本与运行',
      '镜像与显示',
      '录制与采集',
      '应用组件',
      '数据',
      '关于',
    ])
    expect(isSettingsTab('engine')).toBe(true)
    expect(isSettingsTab('mirror')).toBe(true)
    expect(isSettingsTab('capture')).toBe(true)
    expect(isSettingsTab('execution')).toBe(false)
  })

  it('旧 ?tab= key 映射到新 key，并标记需要重写 URL', () => {
    expect(LEGACY_TAB_ALIASES).toEqual({ execution: 'capture', toolchain: 'tools', storage: 'data' })
    expect(resolveSettingsTab('execution')).toBe('capture')
    expect(resolveSettingsTab('toolchain')).toBe('tools')
    expect(resolveSettingsTab('storage')).toBe('data')
    expect(canonicalTabOf('execution')).toBe('capture')
    // 已是新 key / 非法值 / 缺省：不重写 URL
    expect(canonicalTabOf('engine')).toBeNull()
    expect(canonicalTabOf('mirror')).toBeNull()
    expect(canonicalTabOf('capture')).toBeNull()
    expect(canonicalTabOf(undefined)).toBeNull()
    expect(canonicalTabOf(['data'])).toBeNull()
    expect(resolveSettingsTab('nope')).toBe('general')
    expect(resolveSettingsTab(undefined)).toBe('general')
  })
})
