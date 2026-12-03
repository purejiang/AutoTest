import { describe, expect, it } from 'vitest'

import {
  bitrateToMbps,
  detectMirrorPreset,
  mbpsToBitrate,
  MIRROR_PRESET_KEYS,
  MIRROR_PRESETS,
  presetPatch,
} from './mirrorPresets'

describe('mirrorPresets', () => {
  it('预设只批量填 3 个画质键，不碰帧率/裁剪；值在 schema 范围内', () => {
    for (const preset of MIRROR_PRESETS) {
      const patch = presetPatch(preset.value)
      expect(Object.keys(patch).sort()).toEqual([...MIRROR_PRESET_KEYS].sort())
      expect(Object.keys(patch)).not.toContain('scrcpy.max_fps')
      expect(Object.keys(patch)).not.toContain('scrcpy.crop')
      expect(patch['scrcpy.scale']).toBeGreaterThanOrEqual(50)
      expect(patch['scrcpy.scale']).toBeLessThanOrEqual(100)
      expect(patch['scrcpy.max_size']).toBeGreaterThanOrEqual(480)
      expect(patch['scrcpy.video_bit_rate']).toBeGreaterThanOrEqual(1_000_000)
      expect(patch['scrcpy.video_bit_rate']).toBeLessThanOrEqual(32_000_000)
    }
    // 返回的是拷贝，改动不会污染常量
    const patch = presetPatch('standard')
    patch['scrcpy.scale'] = 50
    expect(MIRROR_PRESETS.find((preset) => preset.value === 'standard')?.patch['scrcpy.scale']).toBe(85)
  })

  it('预设回填后能识别出同一预设；帧率/裁剪变化不影响档位', () => {
    for (const preset of MIRROR_PRESETS) {
      expect(detectMirrorPreset({ ...presetPatch(preset.value) })).toBe(preset.value)
    }
    const standard = { ...presetPatch('standard') }
    expect(detectMirrorPreset({ ...standard, 'scrcpy.max_fps': 60, 'scrcpy.crop': '1080:1920:0:0' })).toBe(
      'standard',
    )
  })

  it('任一画质项不匹配或缺值都算自定义；bps ↔ Mbps 换算可逆', () => {
    const standard = { ...presetPatch('standard') }
    expect(detectMirrorPreset({ ...standard, 'scrcpy.scale': 90 })).toBe('custom')
    expect(detectMirrorPreset({ ...standard, 'scrcpy.video_bit_rate': undefined })).toBe('custom')
    expect(detectMirrorPreset({})).toBe('custom')
    expect(bitrateToMbps(10_000_000)).toBe(10)
    expect(bitrateToMbps(6_500_000)).toBe(6.5)
    expect(mbpsToBitrate(6.5)).toBe(6_500_000)
    expect(bitrateToMbps('oops')).toBeNull()
    expect(mbpsToBitrate(null)).toBeNull()
  })
})