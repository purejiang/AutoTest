import { describe, expect, it } from 'vitest'

import { canonicalResourceId, resourceIdMatches } from './resourceId'

describe('resource id canonicalization', () => {
  it('strips host package but preserves android namespace', () => {
    expect(canonicalResourceId('com.hostA:id/login')).toBe('login')
    expect(canonicalResourceId('id/login')).toBe('login')
    expect(canonicalResourceId('login')).toBe('login')
    expect(canonicalResourceId('android:id/button1')).toBe('android:id/button1')
  })

  it('matches by local id only', () => {
    expect(resourceIdMatches('com.hostB:id/login', 'com.hostA:id/login')).toBe(true)
    expect(resourceIdMatches('com.hostA:id/login', 'login')).toBe(true)
    expect(resourceIdMatches('com.hostA:id/button1', 'android:id/button1')).toBe(false)
  })
})
