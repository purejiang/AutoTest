import { describe, expect, it } from 'vitest'

import {
  APP_ACTIONS,
  APP_STATE_OPTIONS,
  ASSERT_KINDS,
  CONDITION_OP_OPTIONS,
  CONDITION_TYPE_OPTIONS,
  FAILURE_ACTION_OPTIONS,
  KEY_OPTIONS,
  RERUN_SAFETY_OPTIONS,
  WAIT_STATE_OPTIONS,
} from './options'

/** 中英文共存统一 `英文（中文）`：全角括号、括号前不留空格。 */
const BILINGUAL = /^[A-Za-z0-9_ +-]+（.+）$/

const ALL_OPTION_GROUPS = {
  KEY_OPTIONS,
  APP_ACTIONS,
  ASSERT_KINDS,
  WAIT_STATE_OPTIONS,
  CONDITION_TYPE_OPTIONS,
  CONDITION_OP_OPTIONS,
  FAILURE_ACTION_OPTIONS,
  RERUN_SAFETY_OPTIONS,
  APP_STATE_OPTIONS,
}

describe('脚本域选项表', () => {
  it('每个选项标签都是「英文（中文）」格式', () => {
    for (const [group, options] of Object.entries(ALL_OPTION_GROUPS)) {
      expect(options.length, group).toBeGreaterThan(0)
      for (const option of options) {
        expect(option.label, `${group}:${option.value}`).toMatch(BILINGUAL)
      }
    }
  })

  it('关键动作与状态的中文标注正确', () => {
    const label = (group: ReadonlyArray<{ value: string; label: string }>, value: string) =>
      group.find((item) => item.value === value)?.label
    expect(label(APP_ACTIONS, 'launch')).toBe('launch（启动）')
    expect(label(APP_ACTIONS, 'grant')).toBe('grant（授权）')
    expect(label(ASSERT_KINDS, 'text_contains')).toBe('text_contains（文本包含）')
    expect(label(WAIT_STATE_OPTIONS, 'visible')).toBe('visible（可见）')
    expect(label(FAILURE_ACTION_OPTIONS, 'abort')).toBe('abort（中止整个运行）')
    expect(label(RERUN_SAFETY_OPTIONS, 'stateful')).toBe('stateful（依赖状态）')
  })

  it('按键补了中文标注，便于不熟悉 KeyEvent 名称的人选择', () => {
    expect(KEY_OPTIONS.find((item) => item.value === 'back')?.label).toBe('back（返回）')
    expect(KEY_OPTIONS.find((item) => item.value === 'volume_up')?.label).toBe('volume_up（音量 +）')
  })
})
