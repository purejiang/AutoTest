// 「镜像与性能 → 触控与同步」的本地开关清单（纯数据）。
//
// 这些开关写 localStorage，与镜像头「显示」菜单共用同一组 key（单一来源在
// features/mirror/lib/displayPrefs.ts），不写后端配置、保存后立即生效。
// 这里只声明展示顺序/文案/默认值，实际读写由 usePersistentFlag 完成。
import {
  DISPLAY_PREF_DEFAULTS,
  DISPLAY_PREF_KEYS,
  SCRIPT_EFFECT_DEFAULT,
  SCRIPT_EFFECT_PREF_KEY,
} from '@/features/mirror/lib/displayPrefs'

export type DisplaySwitchId = 'touchPosition' | 'touchRipple' | 'swipeEffect' | 'touchEffect' | 'scriptEffect'

export interface DisplaySwitchDef {
  /** 稳定 id，用于模板 key / 测试。 */
  id: DisplaySwitchId
  /** localStorage key（与镜像头共用）。 */
  key: string
  label: string
  hint: string
  defaultValue: boolean
}

export const DISPLAY_SWITCHES: readonly DisplaySwitchDef[] = [
  {
    id: 'touchPosition',
    key: DISPLAY_PREF_KEYS.touchPosition,
    label: '显示触控坐标',
    hint: '鼠标在镜像上移动时，在右上角显示最近一次触控位置的设备坐标。',
    defaultValue: DISPLAY_PREF_DEFAULTS.touchPosition,
  },
  {
    id: 'touchRipple',
    key: DISPLAY_PREF_KEYS.touchRipple,
    label: '显示点击位置',
    hint: '在点击位置画一个圆圈标记（不再显示扩散水波）。',
    defaultValue: DISPLAY_PREF_DEFAULTS.touchRipple,
  },
  {
    id: 'swipeEffect',
    key: DISPLAY_PREF_KEYS.swipeEffect,
    label: '滑动轨迹',
    hint: '拖动时显示轨迹线与终点圆点。',
    defaultValue: DISPLAY_PREF_DEFAULTS.swipeEffect,
  },
  {
    id: 'touchEffect',
    key: DISPLAY_PREF_KEYS.touchEffect,
    label: '长按脉冲',
    hint: '按住不动时在触点显示蓄力呼吸环，松开后消失。',
    defaultValue: DISPLAY_PREF_DEFAULTS.touchEffect,
  },
  {
    id: 'scriptEffect',
    key: SCRIPT_EFFECT_PREF_KEY,
    label: '脚本触控回显',
    hint: '脚本执行时显示点击 / 滑动落点，并带「脚本」标记。',
    defaultValue: SCRIPT_EFFECT_DEFAULT,
  },
]