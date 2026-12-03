import { beforeEach, describe, expect, it } from 'vitest'

import {
  DISPLAY_PREF_DEFAULTS,
  DISPLAY_PREF_KEYS,
  readDisplayPref,
  SCRIPT_EFFECT_DEFAULT,
} from './displayPrefs'

describe('displayPrefs', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('keeps the four display keys stable (设置页与镜像头共用)', () => {
    expect(DISPLAY_PREF_KEYS).toEqual({
      touchPosition: 'autotest.mirror.touch-position',
      touchRipple: 'autotest.mirror.touch-ripple',
      swipeEffect: 'autotest.mirror.swipe-effect',
      touchEffect: 'autotest.mirror.touch-effect',
    })
    expect(SCRIPT_EFFECT_DEFAULT).toBe(true)
  })

  it('falls back to defaults when storage is empty', () => {
    expect(readDisplayPref('touchPosition')).toBe(DISPLAY_PREF_DEFAULTS.touchPosition)
    expect(readDisplayPref('touchRipple')).toBe(true)
  })

  it('reads persisted 1/0 values', () => {
    window.localStorage.setItem(DISPLAY_PREF_KEYS.touchPosition, '1')
    window.localStorage.setItem(DISPLAY_PREF_KEYS.touchRipple, '0')
    expect(readDisplayPref('touchPosition')).toBe(true)
    expect(readDisplayPref('touchRipple')).toBe(false)
  })
})