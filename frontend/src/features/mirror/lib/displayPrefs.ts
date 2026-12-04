// 镜像「显示」快捷开关的存储键与默认值（单一来源）。
// Phase 2 的镜像头「显示」菜单用这里的 key；Phase 6 的「设置 → 镜像与性能 → 触控与同步」
// 直接复用同一组常量，避免设置页和镜像头各写一份字符串导致开关不同步。
//
// 注意：这些偏好只影响本地叠加层的视觉反馈，不改变实际注入到设备的点击/滑动。

/** 四个高频开关：跟随显示坐标 / 点击位置（圆圈） / 滑动轨迹 / 长按脉冲。 */
export const DISPLAY_PREF_KEYS = {
  /** v0.3 新增：在镜像上显示最近一次触控的位置与设备坐标。 */
  touchPosition: 'autotest.mirror.touch-position',
  /** 显示点击位置：点击处的圆圈标记（key 沿用旧「点击波纹」）。 */
  touchRipple: 'autotest.mirror.touch-ripple',
  /** 滑动轨迹：拖动时画轨迹线与终点圆点。 */
  swipeEffect: 'autotest.mirror.swipe-effect',
  /** 长按脉冲：按住不动时的呼吸环（沿用 v0.2「点击特效」的 key）。 */
  touchEffect: 'autotest.mirror.touch-effect',
} as const

/** 脚本执行触控回显：保留 v0.2 能力，不在四个「显示」开关内，但同属镜像叠加层。 */
export const SCRIPT_EFFECT_PREF_KEY = 'autotest.mirror.script-effect'

export type DisplayPrefName = keyof typeof DISPLAY_PREF_KEYS

/** 默认值：位置默认关（新信息少打扰），三类动效默认开（保持 v0.2 手感和 README 承诺）。 */
export const DISPLAY_PREF_DEFAULTS: Record<DisplayPrefName, boolean> = {
  touchPosition: false,
  touchRipple: true,
  swipeEffect: true,
  touchEffect: true,
}

/** 脚本触控回显默认开（v0.2 行为）。 */
export const SCRIPT_EFFECT_DEFAULT = true

/** 存储失效（隐私模式/禁用 storage）时的读取兜底。 */
export function readDisplayPref(name: DisplayPrefName): boolean {
  const fallback = DISPLAY_PREF_DEFAULTS[name]
  try {
    const stored = window.localStorage.getItem(DISPLAY_PREF_KEYS[name])
    if (stored === '1') return true
    if (stored === '0') return false
  } catch {
    // 读不到就用默认值
  }
  return fallback
}
