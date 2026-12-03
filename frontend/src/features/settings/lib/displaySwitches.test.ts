import { describe, expect, it } from 'vitest'

import {
  DISPLAY_PREF_DEFAULTS,
  DISPLAY_PREF_KEYS,
  SCRIPT_EFFECT_DEFAULT,
  SCRIPT_EFFECT_PREF_KEY,
} from '@/features/mirror/lib/displayPrefs'

import { DISPLAY_SWITCHES } from './displaySwitches'

describe('displaySwitches', () => {
  it('复用镜像头的 localStorage key 与默认值，不另起一套', () => {
    const byId = Object.fromEntries(DISPLAY_SWITCHES.map((item) => [item.id, item]))
    // 四个「显示」开关与 displayPrefs 常量一一对应
    expect(DISPLAY_SWITCHES.slice(0, 4).map((item) => item.id)).toEqual([
      'touchPosition',
      'touchRipple',
      'swipeEffect',
      'touchEffect',
    ])
    expect(byId.touchPosition.key).toBe(DISPLAY_PREF_KEYS.touchPosition)
    expect(byId.touchRipple.key).toBe(DISPLAY_PREF_KEYS.touchRipple)
    expect(byId.swipeEffect.key).toBe(DISPLAY_PREF_KEYS.swipeEffect)
    expect(byId.touchEffect.key).toBe(DISPLAY_PREF_KEYS.touchEffect)
    expect(byId.scriptEffect.key).toBe(SCRIPT_EFFECT_PREF_KEY)
    // 默认值与 displayPrefs 一致（改一处即可全局生效）
    expect(byId.touchPosition.defaultValue).toBe(DISPLAY_PREF_DEFAULTS.touchPosition)
    expect(byId.touchRipple.defaultValue).toBe(DISPLAY_PREF_DEFAULTS.touchRipple)
    expect(byId.swipeEffect.defaultValue).toBe(DISPLAY_PREF_DEFAULTS.swipeEffect)
    expect(byId.touchEffect.defaultValue).toBe(DISPLAY_PREF_DEFAULTS.touchEffect)
    expect(byId.scriptEffect.defaultValue).toBe(SCRIPT_EFFECT_DEFAULT)
    // key 唯一，避免两个开关写同一个存储位
    const keys = DISPLAY_SWITCHES.map((item) => item.key)
    expect(new Set(keys).size).toBe(keys.length)
  })
})