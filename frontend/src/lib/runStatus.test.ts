import { describe, expect, it } from 'vitest'

import {
  isActiveRunStatus,
  isTerminalRunStatus,
  resolveLiveRunStatus,
  runProgressTone,
  runTerminalTitle,
} from './runStatus'

describe('runStatus', () => {
  it('把 partial 当作终态、不当作活跃状态', () => {
    expect(isTerminalRunStatus('partial')).toBe(true)
    expect(isActiveRunStatus('partial')).toBe(false)
    expect(isTerminalRunStatus('running')).toBe(false)
  })

  it('进度色调覆盖 partial', () => {
    expect(runProgressTone('succeeded')).toBe('green')
    expect(runProgressTone('partial')).toBe('amber')
    expect(runProgressTone('failed')).toBe('red')
    expect(runProgressTone('running')).toBe('')
  })

  it('终态标题覆盖 partial', () => {
    expect(runTerminalTitle('partial')).toBe('部分通过')
    expect(runTerminalTitle('failed')).toBe('运行失败')
  })
})

describe('resolveLiveRunStatus', () => {
  it('lets REST terminal status win over a stale WS "running"', () => {
    expect(resolveLiveRunStatus('running', 'stopped')).toBe('stopped')
    expect(resolveLiveRunStatus('running', 'succeeded')).toBe('succeeded')
    expect(resolveLiveRunStatus('paused', 'failed')).toBe('failed')
  })

  it('prefers WS status while REST is still active (WS is fresher)', () => {
    expect(resolveLiveRunStatus('stopped', 'running')).toBe('stopped')
    expect(resolveLiveRunStatus('paused', 'running')).toBe('paused')
    expect(resolveLiveRunStatus(null, 'running')).toBe('running')
  })

  it('falls back sensibly when either side is missing', () => {
    expect(resolveLiveRunStatus(null, null)).toBe('')
    expect(resolveLiveRunStatus(undefined, 'queued')).toBe('queued')
    expect(resolveLiveRunStatus('running', undefined)).toBe('running')
  })
})
