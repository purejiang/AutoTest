// 状态栏的纯展示逻辑：文案/圆点映射集中在这里，组件只负责渲染与事件。
export type StatusBarHealth = 'loading' | 'ok' | 'degraded' | 'offline'
export type StatusBarDeviceState = 'online' | 'offline' | 'unauthorized' | 'busy' | 'none'

export interface StatusBarRun {
  name: string
  status: string
  stepIndex: number
  totalSteps: number
}

export const HEALTH_META: Record<StatusBarHealth, { text: string; dot: string }> = {
  loading: { text: '后端连接中', dot: 'idle' },
  ok: { text: '后端正常', dot: 'online' },
  degraded: { text: '后端降级', dot: 'paused' },
  offline: { text: '后端离线', dot: 'err' },
}

export const DEVICE_TEXT: Record<StatusBarDeviceState, string> = {
  online: '在线',
  offline: '离线',
  unauthorized: '未授权',
  busy: '占用中',
  none: '未选择设备',
}

export function healthText(health: StatusBarHealth, host: string): string {
  const meta = HEALTH_META[health]
  return health === 'ok' && host ? `${meta.text} · ${host}` : meta.text
}

export function deviceDot(state: StatusBarDeviceState): string {
  switch (state) {
    case 'online':
      return 'online'
    case 'busy':
      return 'busy'
    case 'unauthorized':
      return 'paused'
    case 'offline':
      return 'offline'
    default:
      return 'idle'
  }
}

export function deviceText(state: StatusBarDeviceState, label: string | null | undefined): string {
  if (state === 'none') return DEVICE_TEXT.none
  return `${label || '未知设备'} · ${DEVICE_TEXT[state]}`
}

/** 运行中的文案：运行/暂停/排队/停止中各有明确措辞，其余只显示脚本名。 */
export function runText(run: StatusBarRun | null | undefined): string {
  if (!run) return '无'
  const name = run.name || '未命名脚本'
  if (run.status === 'paused') return `${name} · 已暂停`
  if (run.status === 'queued') return `${name} · 排队中`
  if (run.status === 'stopping') return `${name} · 停止中`
  const total = Math.max(0, Math.trunc(run.totalSteps))
  if (total <= 0) return name
  const index = Math.max(0, Math.min(Math.trunc(run.stepIndex), total))
  return `${name} · 步骤 ${index}/${total}`
}

export function runDot(run: StatusBarRun | null | undefined): string {
  const status = run?.status
  if (!status) return 'idle'
  if (status === 'running') return 'live'
  if (status === 'paused' || status === 'queued' || status === 'stopping') return 'paused'
  return 'idle'
}
