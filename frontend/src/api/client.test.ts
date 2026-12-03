import { describe, expect, it } from 'vitest'

import { ApiError, describeApiError } from './client'

describe('describeApiError 校验失败信息', () => {
  it('业务校验 message 没有 details.errors 时也要展示具体原因', () => {
    const error = new ApiError(
      'VALIDATION_ERROR',
      '子脚本「SDK新账号（国内）」的必填参数为空：ID、name（调用节点 s6 子脚本5）',
      422,
      { missing_sub_script_required: [] },
    )
    const text = describeApiError(error)
    expect(text).toContain('SDK新账号')
    expect(text).toContain('ID、name')
    expect(text).not.toBe('校验失败')
  })

  it('details.errors 优先展示第一条字段错误', () => {
    const error = new ApiError('VALIDATION_ERROR', 'request validation failed', 422, {
      errors: [{ path: 'variables', message: '变量名不合法：bad name' }],
    })
    expect(describeApiError(error)).toContain('变量名不合法：bad name')
  })

  it('纯 request validation failed 且无 errors 时保持简短提示', () => {
    const error = new ApiError('VALIDATION_ERROR', 'request validation failed', 422, {})
    expect(describeApiError(error)).toBe('校验失败')
  })
})
