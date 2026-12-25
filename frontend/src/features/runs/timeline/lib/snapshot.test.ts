import { describe, expect, it } from 'vitest'

import { buildSnapshotGroups } from './snapshot'

describe('buildSnapshotGroups', () => {
  it('returns empty list without snapshot and formats known + unknown fields', () => {
    expect(buildSnapshotGroups(null)).toEqual([])
    const groups = buildSnapshotGroups({
      app: { package: 'com.demo', pss_kb: 2048 },
      battery: { level: 88.25, charging: true, temperature_c: 36.55 },
      network: { type: 'wifi', airplane: false, proxy: 'none', custom_flag: true },
      device: { model: 'Pixel 9' },
    })
    const byTitle = Object.fromEntries(groups.map((g) => [g.title, Object.fromEntries(g.fields.map((f) => [f.label, f.value]))]))
    expect(byTitle['应用']!['PSS 内存']).toBe('2.00 MB')
    expect(byTitle['电池']!['电量']).toBe('88.3%')
    expect(byTitle['电池']!['充电状态']).toBe('充电中')
    expect(byTitle['电池']!['电池温度']).toBe('36.5 ℃')
    expect(byTitle['网络']!['网络类型']).toBe('Wi-Fi')
    expect(byTitle['网络']!['飞行模式']).toBe('关闭')
    expect(byTitle['网络']!['代理']).toBe('无')
    expect(byTitle['网络']!['custom_flag']).toBe('是')
    expect(byTitle['存储']).toBeUndefined()
  })
})
