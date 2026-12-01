// 12 类节点的展示元信息：脚本编辑、运行监控、录制回放共用，避免多份 label 漂移。
import type { NodeType } from '@/types/api'

export interface NodeTypeMeta {
  label: string
  tone: 'blue' | 'green' | 'amber' | 'red' | 'violet' | 'cyan' | 'gray'
  icon: string
  subtitle: string
}

export const NODE_TYPE_META: Record<NodeType, NodeTypeMeta> = {
  click: { label: '点击', tone: 'blue', icon: '👆', subtitle: 'click' },
  long_click: { label: '长按', tone: 'violet', icon: '✋', subtitle: 'long_click' },
  swipe: { label: '滑动', tone: 'cyan', icon: '↔', subtitle: 'swipe' },
  drag: { label: '拖拽', tone: 'violet', icon: '✊', subtitle: 'drag' },
  input: { label: '输入', tone: 'amber', icon: '⌨', subtitle: 'input' },
  key: { label: '按键', tone: 'amber', icon: '⌘', subtitle: 'key' },
  wait: { label: '等待', tone: 'green', icon: '⏳', subtitle: 'wait' },
  app: { label: '应用', tone: 'violet', icon: '▣', subtitle: 'app' },
  shell: { label: 'Shell', tone: 'gray', icon: '>_', subtitle: 'shell' },
  assert: { label: '断言', tone: 'green', icon: '✓', subtitle: 'assert' },
  sub_script: { label: '子脚本', tone: 'blue', icon: '⧉', subtitle: 'sub_script' },
  screenshot: { label: '截图', tone: 'amber', icon: '◉', subtitle: 'screenshot' },
}

export const NODE_TYPES: NodeType[] = [
  'click',
  'long_click',
  'swipe',
  'drag',
  'input',
  'key',
  'wait',
  'app',
  'shell',
  'assert',
  'sub_script',
  'screenshot',
]

/** 「新增节点」菜单分组：12 类节点一次扫完，不必在长列表里找。 */
export const NODE_TYPE_GROUPS: Array<{ label: string; types: NodeType[] }> = [
  { label: '交互', types: ['click', 'long_click', 'swipe', 'drag', 'input', 'key'] },
  { label: '流程', types: ['wait', 'app', 'sub_script'] },
  { label: '校验与采集', types: ['assert', 'screenshot'] },
  { label: '系统', types: ['shell'] },
]
