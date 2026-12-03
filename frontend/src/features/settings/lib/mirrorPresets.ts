// 镜像画质预设（纯逻辑）。预设 = 只打包「画质」三项 scrcpy 覆盖值：
//   - scrcpy.scale（按设备长边缩放百分比）
//   - scrcpy.max_size（长边上限）
//   - scrcpy.video_bit_rate（码率，后端存 bps）
// 帧率（scrcpy.max_fps）与裁剪（scrcpy.crop）与画质档位正交，始终单独可调；
// 说明文字里的 Mbps 只是展示，落库仍走现有 PUT /api/settings，不新增 key。

export const MIRROR_PRESET_KEYS = [
  'scrcpy.scale',
  'scrcpy.max_size',
  'scrcpy.video_bit_rate',
] as const

export type MirrorPresetValue = 'light' | 'standard' | 'hd'
export type MirrorPresetKey = MirrorPresetValue | 'custom'

export interface MirrorPresetPatch {
  'scrcpy.scale': number
  'scrcpy.max_size': number
  'scrcpy.video_bit_rate': number
}

export interface MirrorPreset {
  value: MirrorPresetValue
  label: string
  detail: string
  note: string
  recommended: boolean
  patch: MirrorPresetPatch
}

export const MIRROR_PRESETS: readonly MirrorPreset[] = [
  {
    value: 'light',
    label: '轻量',
    detail: '70% · 6Mbps',
    note: '省带宽 / 老电脑',
    recommended: false,
    patch: { 'scrcpy.scale': 70, 'scrcpy.max_size': 4096, 'scrcpy.video_bit_rate': 6_000_000 },
  },
  {
    value: 'standard',
    label: '标准',
    detail: '85% · 10Mbps',
    note: '日常调试推荐',
    recommended: true,
    patch: { 'scrcpy.scale': 85, 'scrcpy.max_size': 4096, 'scrcpy.video_bit_rate': 10_000_000 },
  },
  {
    value: 'hd',
    label: '高清',
    detail: '100% 原生 · 16Mbps',
    note: '看细节 / 截图核对',
    recommended: false,
    patch: { 'scrcpy.scale': 100, 'scrcpy.max_size': 4096, 'scrcpy.video_bit_rate': 16_000_000 },
  },
]

/** 预设 -> 一组 scrcpy 覆盖值（拷贝，避免调用方改动常量）。 */
export function presetPatch(value: MirrorPresetValue): MirrorPresetPatch {
  const preset = MIRROR_PRESETS.find((item) => item.value === value)
  if (!preset) throw new Error(`unknown mirror preset: ${value}`)
  return { ...preset.patch }
}

/**
 * 当前草稿命中的预设；任一画质项不匹配 / 缺值都算「自定义」。
 * 帧率、裁剪不参与判断（它们不改变画质档位）。
 */
export function detectMirrorPreset(values: Record<string, unknown>): MirrorPresetKey {
  const matched = MIRROR_PRESETS.find((preset) => {
    for (const key of MIRROR_PRESET_KEYS) {
      const actual = Number(values[key])
      if (!Number.isFinite(actual) || actual !== preset.patch[key]) return false
    }
    return true
  })
  return matched?.value ?? 'custom'
}

/** bps -> Mbps（保留一位小数），空值/非法值返回 null。 */
export function bitrateToMbps(bps: unknown): number | null {
  if (bps === null || bps === undefined || bps === '') return null
  const value = Number(bps)
  if (!Number.isFinite(value)) return null
  return Math.round((value / 1_000_000) * 10) / 10
}

/** Mbps -> bps，空值/非法值返回 null。 */
export function mbpsToBitrate(mbps: unknown): number | null {
  if (mbps === null || mbps === undefined || mbps === '') return null
  const value = Number(mbps)
  if (!Number.isFinite(value)) return null
  return Math.round(value * 1_000_000)
}