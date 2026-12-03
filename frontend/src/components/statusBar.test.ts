import { describe, expect, it } from 'vitest'

import {
  deviceDot,
  deviceText,
  healthText,
  HEALTH_META,
  runDot,
  runText,
} from './statusBar'

describe('statusBar helpers', () => {
  it('renders health text with host only when ok', () => {
    expect(healthText('ok', '127.0.0.1:8787')).toBe('后端正常 · 127.0.0.1:8787')
    expect(healthText('ok', '')).toBe('后端正常')
    expect(healthText('offline', '127.0.0.1:8787')).toBe('后端离线')
    expect(healthText('degraded', 'x')).toBe('后端降级')
    expect(HEALTH_META.offline.dot).toBe('err')
  })

  it('maps device states to dot + text', () => {
    expect(deviceDot('online')).toBe('online')
    expect(deviceDot('unauthorized')).toBe('paused')
    expect(deviceDot('none')).toBe('idle')
    expect(deviceText('none', null)).toBe('未选择设备')
    expect(deviceText('online', 'Pixel 8')).toBe('Pixel 8 · 在线')
    expect(deviceText('busy', 'Pixel 8')).toBe('Pixel 8 · 占用中')
    expect(deviceText('offline', null)).toBe('未知设备 · 离线')
  })

  it('formats run text for idle / running / paused / queued', () => {
    expect(runText(null)).toBe('无')
    expect(runText({ name: '下单', status: 'running', stepIndex: 3, totalSteps: 12 })).toBe(
      '下单 · 步骤 3/12',
    )
    expect(runText({ name: '下单', status: 'paused', stepIndex: 3, totalSteps: 12 })).toBe(
      '下单 · 已暂停',
    )
    expect(runText({ name: '下单', status: 'queued', stepIndex: 0, totalSteps: 12 })).toBe(
      '下单 · 排队中',
    )
    expect(runText({ name: '下单', status: 'running', stepIndex: 99, totalSteps: 12 })).toBe(
      '下单 · 步骤 12/12',
    )
    expect(runText({ name: '', status: 'running', stepIndex: 0, totalSteps: 0 })).toBe('未命名脚本')
  })

  it('maps run status to dot tone', () => {
    expect(runDot(null)).toBe('idle')
    expect(runDot({ name: 'a', status: 'running', stepIndex: 1, totalSteps: 2 })).toBe('live')
    expect(runDot({ name: 'a', status: 'paused', stepIndex: 1, totalSteps: 2 })).toBe('paused')
    expect(runDot({ name: 'a', status: 'switching', stepIndex: 0, totalSteps: 2 })).toBe('idle')
  })
})
