// 设置项 → 设置组映射（纯逻辑），每个设置组对应页内一个 SettingsSection。
//
// 后端 SETTINGS_SCHEMA 的 key 分三类落位：
//  1) 普通设置项：按 GROUP_KEYS 落到某个表单小节；
//  2) 镜像画质项：由 MirrorConfigCard 的画质/帧率区渲染，不走 GROUP_KEYS；
//  3) 启动项（bootstrap）：只读展示在「数据 → 位置」。
// 新增设置项时在这里登记，分组单测会校验「每个 schema key 恰好落位一次」。
import type { SettingsTab } from './settingsTabs'

export type KeyGroup =
  | 'security'
  | 'engineLimits'
  | 'scriptDefaults'
  | 'recordingBehavior'
  | 'recordingVideo'
  | 'captureLogNetwork'
  | 'captureDeviceMetrics'
  | 'components'
  | 'storage'

export const GROUP_KEYS: Record<KeyGroup, readonly string[]> = {
  security: ['security.token'],
  engineLimits: [
    'engine.poll_interval_ms',
    'engine.default_timeout_ms',
    'engine.screenshot_timeout_ms',
    'engine.max_total_ms',
    'engine.max_steps',
  ],
  scriptDefaults: [
    'engine.default_delay_before_ms',
    'engine.default_delay_after_ms',
    'engine.default_on_fail',
    'engine.screenshot_on_fail',
    'engine.screenshot_each_step',
  ],
  recordingBehavior: [
    'recording.click_dump',
    'recording.confirm_before_save',
    'recording.screenshot',
    'recording.target_mode',
    'recording.gap_cap_ms',
  ],
  recordingVideo: [
    'recording.video',
    'recording.video_size',
    'recording.video_bit_rate',
    'recording.video_max_minutes',
    'recording.video_min_free_mb',
  ],
  captureLogNetwork: [
    'capture.logcat_auto_attach',
    'capture.network.enabled',
    'capture.network.mode',
    'capture.network.port',
  ],
  captureDeviceMetrics: [
    'capture.device_state.enabled',
    'capture.device_state.interval_s',
    'capture.app_fps.interval_s',
  ],
  components: ['adb.path', 'adb.connect_timeout_s', 'scrcpy.jar'],
  storage: [
    'retention.days',
    'retention.report_exclude_video',
    'report.auto_generate',
    'retention.report_max_mb',
  ],
}

/** 由 MirrorConfigCard 单独渲染的画质项（预设批量填的就是前三个）。 */
export const MIRROR_QUALITY_KEYS = [
  'scrcpy.scale',
  'scrcpy.max_size',
  'scrcpy.max_fps',
  'scrcpy.video_bit_rate',
  'scrcpy.crop',
] as const

/** 启动项：只读展示，改配置文件/环境变量后重启。 */
export const BOOTSTRAP_KEYS = ['runtime.data_dir'] as const

/** 每个设置组所属的 tab（分组映射的单一来源）。 */
export const GROUP_TAB: Record<KeyGroup, SettingsTab> = {
  security: 'general',
  engineLimits: 'engine',
  scriptDefaults: 'engine',
  recordingBehavior: 'capture',
  recordingVideo: 'capture',
  captureLogNetwork: 'capture',
  captureDeviceMetrics: 'capture',
  components: 'tools',
  storage: 'data',
}

export type SettingPlacement = KeyGroup | 'mirror-quality' | 'bootstrap'

/** key 落在哪个位置；未知 key 返回 null（新增设置项忘了登记时单测会失败）。 */
export function placementOf(key: string): SettingPlacement | null {
  for (const group of Object.keys(GROUP_KEYS) as KeyGroup[]) {
    if (GROUP_KEYS[group].includes(key)) return group
  }
  if ((MIRROR_QUALITY_KEYS as readonly string[]).includes(key)) return 'mirror-quality'
  if ((BOOTSTRAP_KEYS as readonly string[]).includes(key)) return 'bootstrap'
  return null
}

/** 所有已登记 key（用于单测校验没有重复/遗漏）。 */
export function allGroupedKeys(): string[] {
  return Object.values(GROUP_KEYS).flatMap((keys) => [...keys])
}
