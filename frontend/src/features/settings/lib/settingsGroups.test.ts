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

// 与后端 backend/app/config.py SETTINGS_SCHEMA 对齐的 41 个 key（含三态截图全局默认）。
const SCHEMA_KEYS = [
  'adb.path',
  'adb.connect_timeout_s',
  'runtime.data_dir',
  'engine.poll_interval_ms',
  'engine.default_timeout_ms',
  'engine.screenshot_timeout_ms',
  'engine.screenshot_on_fail',
  'engine.screenshot_each_step',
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
  'capture.app_fps.interval_s',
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
    expect(placementOf('scrcpy.jar')).toBe('components')
    expect(placementOf('runtime.data_dir')).toBe('bootstrap')
    expect(placementOf('unknown.key')).toBeNull()
  })

  it('v0.5.0/v0.5.1 新 key 落位：采集配置落 capture，自动报告开关落 storage', () => {
    expect(SCHEMA_KEYS).toHaveLength(41)
    for (const key of [
      'capture.device_state.enabled',
      'capture.device_state.interval_s',
      'capture.app_fps.interval_s',
    ]) {
      expect(placementOf(key)).toBe('captureDeviceMetrics')
    }
    expect(placementOf('capture.network.mode')).toBe('captureLogNetwork')
    expect(placementOf('capture.logcat_auto_attach')).toBe('captureLogNetwork')
    expect(placementOf('report.auto_generate')).toBe('storage')
    // 自动报告开关与报告排除视频同处「保留与报告」分组
    expect(GROUP_KEYS.storage).toContain('report.auto_generate')
    expect(GROUP_KEYS.storage).toContain('retention.report_exclude_video')
  })

  it('每个设置组都映射到合法 tab，镜像画质与表单分组分别落位', () => {
    for (const key of Object.keys(GROUP_TAB) as Array<keyof typeof GROUP_TAB>) {
      expect(isSettingsTab(GROUP_TAB[key])).toBe(true)
      expect(GROUP_KEYS[key].length).toBeGreaterThan(0)
    }
    const tabs = new Set(Object.values(GROUP_TAB))
    // general/engine/capture/tools/data 有表单分组；mirror 由 MirrorConfigCard + 触控回显组成，about 只读
    expect([...tabs].sort()).toEqual(['capture', 'data', 'engine', 'general', 'tools'])
    expect(isSettingsTab('mirror')).toBe(true)
    expect(MIRROR_QUALITY_KEYS.length).toBeGreaterThan(0)
    // 通用 = 界面/启动本地偏好 + 访问安全
    expect(GROUP_TAB.security).toBe('general')
    // 脚本与运行 = 运行限制 + 新建脚本默认值
    expect(GROUP_TAB.engineLimits).toBe('engine')
    expect(GROUP_TAB.scriptDefaults).toBe('engine')
    // 录制与采集 = 录制 + 录屏 + 日志与抓包 + 设备状态与帧率
    expect(GROUP_TAB.recordingBehavior).toBe('capture')
    expect(GROUP_TAB.recordingVideo).toBe('capture')
    expect(GROUP_TAB.captureLogNetwork).toBe('capture')
    expect(GROUP_TAB.captureDeviceMetrics).toBe('capture')
    // 应用组件 = 组件路径与参数；数据 = 保留与报告
    expect(GROUP_TAB.components).toBe('tools')
    expect(GROUP_TAB.storage).toBe('data')
  })
})
