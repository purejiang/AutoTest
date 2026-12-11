// 脚本域选项表（单一来源）：中英文共存统一 `英文（中文）`。
// 原来散落在 ParamsEditor / ConditionNodeEditor / ScriptSettingsForm / nodeDefaults，
// 这里收口后，组件只负责渲染，不再各自维护文案。
import { bilingual } from '@/lib/labels'
import type { RerunSafety } from '@/types/api'

/** 按键节点 key 选项（中文标注便于不认识 KeyEvent 名称的人选择）。 */
export const KEY_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  ['back', '返回'],
  ['home', '主页'],
  ['recents', '最近任务'],
  ['enter', '回车'],
  ['delete', '删除'],
  ['volume_up', '音量 +'],
  ['volume_down', '音量 -'],
  ['power', '电源'],
  ['menu', '菜单'],
  ['notification', '通知栏'],
].map(([key, zh]) => ({ value: key, label: bilingual(key, zh) }))

/** 应用节点操作。 */
export const APP_ACTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'launch', label: bilingual('launch', '启动') },
  { value: 'stop', label: bilingual('stop', '停止') },
  { value: 'clear', label: bilingual('clear', '清除数据') },
  { value: 'restart', label: bilingual('restart', '重启') },
  { value: 'grant', label: bilingual('grant', '授权') },
]

/** 断言节点类型。 */
export const ASSERT_KINDS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'exists', label: bilingual('exists', '存在') },
  { value: 'not_exists', label: bilingual('not_exists', '不存在') },
  { value: 'text_contains', label: bilingual('text_contains', '文本包含') },
  { value: 'foreground', label: bilingual('foreground', '前台应用') },
]

/** 目标/断言/等待共用：元素可见状态。 */
export const WAIT_STATE_OPTIONS: ReadonlyArray<{ value: 'visible' | 'gone'; label: string }> = [
  { value: 'visible', label: bilingual('visible', '可见') },
  { value: 'gone', label: bilingual('gone', '消失') },
]

/** 执行条件：应用在前台/后台。 */
export const APP_STATE_OPTIONS: ReadonlyArray<{
  value: 'foreground' | 'background'
  label: string
}> = [
  { value: 'foreground', label: bilingual('foreground', '前台') },
  { value: 'background', label: bilingual('background', '后台') },
]

/** 执行条件叶子类型。 */
export const CONDITION_TYPE_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'target', label: bilingual('target', '目标') },
  { value: 'app', label: bilingual('app', '应用') },
  { value: 'time', label: bilingual('time', '时间') },
]

/** 条件分组逻辑运算。 */
export const CONDITION_OP_OPTIONS: ReadonlyArray<{ value: 'and' | 'or'; label: string }> = [
  { value: 'and', label: bilingual('AND', '且') },
  { value: 'or', label: bilingual('OR', '或') },
]

/** 失败策略（重试用尽后）；节点级还额外有「继承脚本默认 / goto」。 */
export const FAILURE_ACTION_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'abort', label: bilingual('abort', '中止整个运行') },
  { value: 'continue', label: bilingual('continue', '继续下一步') },
  { value: 'goto', label: bilingual('goto', '跳转到节点，高级') },
]

/** 节点重跑安全性。 */
export const RERUN_SAFETY_OPTIONS: ReadonlyArray<{ value: RerunSafety; label: string }> = [
  { value: 'safe', label: bilingual('safe', '可安全重跑') },
  { value: 'stateful', label: bilingual('stateful', '依赖状态') },
  { value: 'destructive', label: bilingual('destructive', '禁止重跑') },
]
