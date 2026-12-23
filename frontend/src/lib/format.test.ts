import { describe, expect, it } from 'vitest'

import {
  formatBytes,
  formatDuration,
  formatElapsedClock,
  formatShortDateTime,
  isActiveRunStatus,
  isTerminalRunStatus,
  numberOrNull,
  runDurationMs,
  stepSubScriptContext,
  runEventLabel,
  runEventTone,
  runProgress,
  runStatusMeta,
  settingSourceMeta,
  sourceMeta,
  stepStatusMeta,
  summarizeRunEvent,
} from './format'

describe('formatDuration', () => {
  it('handles empty/invalid values', () => {
    expect(formatDuration()).toBe('—')
    expect(formatDuration(null)).toBe('—')
    expect(formatDuration(Number.NaN)).toBe('—')
  })

  it('formats ms / seconds / minutes / hours', () => {
    expect(formatDuration(0)).toBe('0 ms')
    expect(formatDuration(999)).toBe('999 ms')
    expect(formatDuration(1000)).toBe('1.00 s')
    expect(formatDuration(1500)).toBe('1.50 s')
    expect(formatDuration(65_000)).toBe('1m 05s')
    expect(formatDuration(3_661_000)).toBe('1h 01m')
    expect(formatDuration(-5)).toBe('0 ms')
  })
})

describe('formatElapsedClock', () => {
  it('handles empty/invalid values', () => {
    expect(formatElapsedClock()).toBe('—')
    expect(formatElapsedClock(null)).toBe('—')
    expect(formatElapsedClock(Number.NaN)).toBe('—')
  })

  it('floors to whole seconds and supports hours', () => {
    expect(formatElapsedClock(0)).toBe('00:00')
    expect(formatElapsedClock(999)).toBe('00:00')
    expect(formatElapsedClock(1000)).toBe('00:01')
    expect(formatElapsedClock(65_999)).toBe('01:05')
    expect(formatElapsedClock(3_661_000)).toBe('1:01:01')
    expect(formatElapsedClock(-5)).toBe('00:00')
  })
})

describe('formatBytes', () => {
  it('handles empty values', () => {
    expect(formatBytes()).toBe('—')
    expect(formatBytes(null)).toBe('—')
  })

  it('formats B/KB/MB with fixed precision', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(1023)).toBe('1023 B')
    expect(formatBytes(1024)).toBe('1.00 KB')
    expect(formatBytes(10 * 1024)).toBe('10.0 KB')
    expect(formatBytes(100 * 1024)).toBe('100 KB')
    expect(formatBytes(1024 * 1024)).toBe('1.00 MB')
  })
})

describe('runProgress', () => {
  it('returns zero for empty totals', () => {
    expect(runProgress({ total_steps: 0 })).toEqual({ current: 0, total: 0, percent: 0 })
    expect(runProgress({})).toEqual({ current: 0, total: 0, percent: 0 })
  })

  it('counts the current node as processed', () => {
    expect(runProgress({ status: 'running', total_steps: 10, step_index: 0 })).toEqual({
      current: 1,
      total: 10,
      percent: 10,
    })
    expect(runProgress({ status: 'running', total_steps: 10, step_index: 99 })).toEqual({
      current: 10,
      total: 10,
      percent: 100,
    })
  })

  it('special-cases queued / succeeded', () => {
    expect(runProgress({ status: 'queued', total_steps: 5, step_index: 2 })).toEqual({
      current: 0,
      total: 5,
      percent: 0,
    })
    expect(runProgress({ status: 'succeeded', total_steps: 5, step_index: 2 })).toEqual({
      current: 5,
      total: 5,
      percent: 100,
    })
  })

  it('falls back to summary.total_steps', () => {
    expect(runProgress({ status: 'running', summary: { total_steps: 4 }, step_index: 1 })).toEqual({
      current: 2,
      total: 4,
      percent: 50,
    })
  })
})

describe('status meta', () => {
  it('maps known run / step statuses and keeps unknown labels', () => {
    expect(runStatusMeta('succeeded')).toEqual({ label: '成功', tone: 'green' })
    expect(runStatusMeta('partial')).toEqual({ label: '部分通过', tone: 'amber' })
    expect(runStatusMeta('weird')).toEqual({ label: 'weird', tone: 'gray' })
    expect(runStatusMeta()).toEqual({ label: '未知', tone: 'gray' })
    expect(stepStatusMeta('failed')).toEqual({ label: '失败', tone: 'red' })
    expect(stepStatusMeta('running')).toEqual({ label: '执行中', tone: 'blue' })
  })

  it('maps script source and setting source', () => {
    expect(sourceMeta('mirror')).toEqual({ label: '镜像录制', tone: 'green' })
    expect(sourceMeta('unknown')).toEqual({ label: 'unknown', tone: 'gray' })
    expect(settingSourceMeta('file')).toEqual({ label: '配置文件', tone: 'blue' })
    expect(settingSourceMeta()).toEqual({ label: '默认值', tone: 'gray' })
  })

  it('separates active / terminal statuses', () => {
    expect(isActiveRunStatus('paused')).toBe(true)
    expect(isActiveRunStatus('succeeded')).toBe(false)
    expect(isTerminalRunStatus('succeeded')).toBe(true)
    expect(isTerminalRunStatus('partial')).toBe(true)
    expect(isTerminalRunStatus('running')).toBe(false)
  })
})

describe('run events', () => {
  it('picks tone by event type and payload', () => {
    expect(runEventTone('step_finished', { status: 'failed' })).toBe('red')
    expect(runEventTone('step_finished', { status: 'passed' })).toBe('green')
    expect(runEventTone('run_finished', { status: 'partial' })).toBe('amber')
    expect(runEventTone('assert_result', { passed: false })).toBe('red')
    expect(runEventTone('when_result', { met: false })).toBe('amber')
    expect(runEventTone('unknown')).toBe('gray')
  })

  it('summarizes run_started and labels special events', () => {
    expect(runEventLabel('when_started')).toBe('条件检查')
    expect(runEventLabel('step_started')).toBe('step_started')
    expect(
      summarizeRunEvent({
        type: 'run_started',
        payload: { script_name: '登录', device_serial: 'fake-1', total_steps: 3 },
      }),
    ).toBe('登录 → fake-1（共 3 步）')
  })
})

describe('capture / report events (v0.5.0)', () => {
  it('labels and tones', () => {
    expect(runEventLabel('capture_summary')).toBe('采集概览')
    expect(runEventLabel('report_failed')).toBe('报告生成失败')
    expect(runEventTone('capture_summary')).toBe('blue')
    expect(runEventTone('report_failed')).toBe('red')
  })

  it('summarizes capture_summary with enabled channels, samples and error count', () => {
    const summary = summarizeRunEvent({
      type: 'capture_summary',
      payload: {
        run_id: 3,
        serial: 'fake-1',
        channels: {
          logcat: { started: true, lines: 120 },
          network: { started: true, record_count: 8, domain_count: 5 },
          device_state: { started: true, samples: 12 },
        },
        errors: [{ source: 'network', message: 'proxy failed' }],
      },
    })
    expect(summary).toContain('logcat 120 行')
    expect(summary).toContain('抓包 8 条记录')
    expect(summary).toContain('设备状态 12 个样本')
    expect(summary).toContain('错误 1')
  })

  it('capture_summary shows only started channels and zero errors when clean', () => {
    const summary = summarizeRunEvent({
      type: 'capture_summary',
      payload: {
        channels: {
          logcat: { started: false },
          network: { started: false, record_count: 0 },
          device_state: { started: true, samples: 3 },
        },
        errors: [],
      },
    })
    expect(summary).toContain('设备状态 3 个样本')
    expect(summary).not.toContain('logcat')
    expect(summary).not.toContain('抓包')
    expect(summary).toContain('错误 0')

    const none = summarizeRunEvent({ type: 'capture_summary', payload: { channels: {}, errors: [] } })
    expect(none).toContain('无启用通道')
    expect(none).toContain('错误 0')
  })

  it('summarizes report_failed with code and message', () => {
    const summary = summarizeRunEvent({
      type: 'report_failed',
      payload: { code: 'REPORT_TOO_LARGE', message: 'report exceeds 500 MB' },
    })
    expect(summary).toContain('报告生成失败')
    expect(summary).toContain('REPORT_TOO_LARGE')
    expect(summary).toContain('report exceeds 500 MB')
  })
})

describe('misc formatters', () => {
  it('formats short dates defensively', () => {
    expect(formatShortDateTime()).toBe('—')
    expect(formatShortDateTime('not-a-date')).toBe('not-a-date')
  })

  it('parses numbers defensively', () => {
    expect(numberOrNull('12')).toBe(12)
    expect(numberOrNull('abc')).toBeNull()
    expect(numberOrNull('')).toBeNull()
  })

  it('prefers summary.duration_ms and falls back to timestamps', () => {
    expect(runDurationMs({ summary: { duration_ms: 123 } })).toBe(123)
    expect(runDurationMs({ started_at: '2026-01-01T00:00:00Z', ended_at: '2026-01-01T00:00:02Z' })).toBe(2000)
    expect(runDurationMs({})).toBeNull()
  })
})

describe('stepSubScriptContext', () => {
  const base = {
    id: 1,
    run_id: 1,
    step_id: 'c1',
    step_name: '子点击',
    step_type: 'click',
    step_index: 0,
    status: 'passed',
    attempts: 1,
    started_at: null,
    ended_at: null,
    duration_ms: 1,
    error: null,
    output: null,
  } as const

  it('解析后端写入的父节点/深度/脚本名', () => {
    const ctx = stepSubScriptContext({
      ...base,
      output: {
        sub_script: {
          parent_step_id: 'p1',
          depth: 2,
          script_id: 's-child',
          script_name: '子脚本',
        },
      },
    })
    expect(ctx).toEqual({
      parentStepId: 'p1',
      depth: 2,
      scriptId: 's-child',
      scriptName: '子脚本',
      parentPath: [],
    })
  })

  it('解析 parent_path（缺失时为空数组）', () => {
    const ctx = stepSubScriptContext({
      ...base,
      output: {
        sub_script: {
          parent_step_id: 's5',
          parent_path: ['s2', 's5'],
          depth: 2,
          script_id: 's-child',
          script_name: '子脚本',
        },
      },
    })
    expect(ctx?.parentPath).toEqual(['s2', 's5'])
  })

  it('普通节点/旧运行返回 null', () => {
    expect(stepSubScriptContext({ ...base, output: { ok: true } })).toBeNull()
    expect(stepSubScriptContext({ ...base, output: null })).toBeNull()
  })
})

describe('boundary events', () => {
  it('labels and tones for popup/boundary events', () => {
    expect(runEventTone('popup_detected')).toBe('amber')
    expect(runEventTone('popup_handled')).toBe('green')
    expect(runEventTone('boundary_violation')).toBe('red')
    expect(runEventLabel('popup_detected')).toBe('弹窗检测')
    expect(runEventLabel('popup_handled')).toBe('弹窗处理')
    expect(runEventLabel('boundary_violation')).toBe('边界终止')
  })

  it('summarizes popup_detected / popup_handled / boundary_violation', () => {
    const detected = summarizeRunEvent({
      type: 'popup_detected',
      payload: {
        step_id: 's1',
        package: 'com.android.permissioncontroller',
        rule_id: 'allow-notification',
        matched_text: '发送通知',
      },
    })
    expect(detected).toContain('s1 检测到弹窗')
    expect(detected).toContain('allow-notification')
    expect(detected).toContain('发送通知')

    const handled = summarizeRunEvent({
      type: 'popup_handled',
      payload: {
        step_id: 's1',
        rule_id: 'allow-notification',
        action: 'click',
        package_before: 'com.android.permissioncontroller',
        package_after: 'com.example.game',
        rule_handled_count: 1,
        run_handled_count: 2,
        duration_ms: 120,
      },
    })
    expect(handled).toContain('已处理弹窗')
    expect(handled).toContain('com.android.permissioncontroller → com.example.game')
    expect(handled).toContain('规则 1 次 / 运行 2 次')

    const violation = summarizeRunEvent({
      type: 'boundary_violation',
      payload: {
        step_id: 's1',
        code: 'APP_ESCAPED',
        reason: 'unexpected_package',
        package: 'com.android.launcher',
        artifact_id: 9,
      },
    })
    expect(violation).toContain('s1 边界终止')
    expect(violation).toContain('APP_ESCAPED/unexpected_package')
    expect(violation).toContain('截图 #9')
  })
})
