import { describe, expect, it } from 'vitest'

import {
  allGroupedKeys,
  BOOTSTRAP_KEYS,
  GROUP_KEYS,
  GROUP_TAB,
  MIRROR_QUALITY_KEYS,
  placementOf,
} from './settingsGroups'
import { isSettingsTab } from './settingsTabs'

// 与后端 backend/app/config.py SETTINGS_SCHEMA 对齐的 38 个 key（v0.5.0 新增 4 个）。
const SCHEMA_KEYS = [
  'adb.path',
  'adb.connect_timeout_s',
  'runtime.data_dir',
  'engine.poll_interval_ms',
  'engine.default_timeout_ms',
  'engine.screenshot_timeout_ms',
  'engine.default_delay_before_ms',
  'engine.default_delay_after_ms',
  'engine.default_on_fail',
  'engine.max_total_ms',
  'engine.max_steps',
  'scrcpy.scale',
  'scrcpy.max_size',
  'scrcpy.max_fps',
  'scrcpy.video_bit_rate',
  'scrcpy.crop',
  'scrcpy.jar',
  'recording.click_dump',
  'recording.confirm_before_save',
  'recording.screenshot',
  'recording.target_mode',
  'recording.gap_cap_ms',
  'recording.video',
  'recording.video_size',
  'recording.video_bit_rate',
  'recording.video_max_minutes',
  'recording.video_min_free_mb',
  'capture.logcat_auto_attach',
  'capture.network.enabled',
  'capture.network.port',
  'capture.network.mode',
  'capture.device_state.enabled',
  'capture.device_state.interval_s',
  'retention.days',
  'retention.report_exclude_video',
  'report.auto_generate',
  'retention.report_max_mb',
  'security.token',
]

describe('settingsGroups', () => {
  it('每个设置项恰好落位一次（表单分组 / 镜像画质 / 启动项）', () => {
    const grouped = allGroupedKeys()
    // 表单分组内不重复
    expect(new Set(grouped).size).toBe(grouped.length)
    // grouped + 画质 + 启动项 = 后端 schema 全量
    const covered = [...grouped, ...MIRROR_QUALITY_KEYS, ...BOOTSTRAP_KEYS]
    expect(new Set(covered).size).toBe(covered.length)
    expect([...covered].sort()).toEqual([...SCHEMA_KEYS].sort())
    // 落位函数与清单一致
    for (const key of SCHEMA_KEYS) expect(placementOf(key)).not.toBeNull()
    expect(placementOf('scrcpy.scale')).toBe('mirror-quality')
    expect(placementOf('scrcpy.jar')).toBe('scrcpyJar')
    expect(placementOf('runtime.data_dir')).toBe('bootstrap')
    expect(placementOf('unknown.key')).toBeNull()
  })

  it('v0.5.0 新 key 落位：采集配置落 capture，自动报告开关落 storage', () => {
    expect(SCHEMA_KEYS).toHaveLength(38)
    for (const key of [
      'capture.device_state.enabled',
      'capture.device_state.interval_s',
      'capture.network.mode',
    ]) {
      expect(placementOf(key)).toBe('capture')
    }
    expect(placementOf('report.auto_generate')).toBe('storage')
    // 自动报告开关与报告排除视频同处「存储与保留」分组
    expect(GROUP_KEYS.storage).toContain('report.auto_generate')
    expect(GROUP_KEYS.storage).toContain('retention.report_exclude_video')
  })

  it('每个表单分组都映射到合法 tab，镜像画质与表单分组分别落位', () => {
    for (const key of Object.keys(GROUP_TAB) as Array<keyof typeof GROUP_TAB>) {
      expect(isSettingsTab(GROUP_TAB[key])).toBe(true)
      expect(GROUP_KEYS[key].length).toBeGreaterThan(0)
    }
    const tabs = new Set(Object.values(GROUP_TAB))
    // general/capture/tools/data 有表单分组；mirror 由 MirrorConfigCard + 触控开关组成，about 只读
    expect([...tabs].sort()).toEqual(['capture', 'data', 'general', 'tools'])
    expect(isSettingsTab('mirror')).toBe(true)
    expect(MIRROR_QUALITY_KEYS.length).toBeGreaterThan(0)
    // 通用 = 运行默认值 + 访问安全
    expect(GROUP_TAB.engine).toBe('general')
    expect(GROUP_TAB.security).toBe('general')
    // 录制与采集 = 录制 + 采集（v0.5.0 从镜像与性能拆出）
    expect(GROUP_TAB.recording).toBe('capture')
    expect(GROUP_TAB.capture).toBe('capture')
    expect(GROUP_TAB.adb).toBe('tools')
    expect(GROUP_TAB.scrcpyJar).toBe('tools')
    expect(GROUP_TAB.storage).toBe('data')
  })
})
