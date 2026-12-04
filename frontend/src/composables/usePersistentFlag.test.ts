import { effectScope } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { usePersistentFlag } from './usePersistentFlag'

function setup(key: string, defaultValue?: boolean) {
  const scope = effectScope()
  const flag = scope.run(() => usePersistentFlag(key, defaultValue))!
  return { flag, scope }
}

afterEach(() => {
  window.localStorage.clear()
})

describe('usePersistentFlag', () => {
  it('uses the default when nothing is stored', () => {
    const { flag, scope } = setup('test.flag.default')
    expect(flag.value).toBe(true)
    scope.stop()
    const { flag: off, scope: offScope } = setup('test.flag.default-off', false)
    expect(off.value).toBe(false)
    offScope.stop()
  })

  it("reads '1' / '0' and ignores other values", () => {
    window.localStorage.setItem('test.flag.one', '1')
    window.localStorage.setItem('test.flag.zero', '0')
    window.localStorage.setItem('test.flag.bad', 'yes')
    expect(setup('test.flag.one').flag.value).toBe(true)
    expect(setup('test.flag.zero').flag.value).toBe(false)
    expect(setup('test.flag.bad', false).flag.value).toBe(false)
  })

  it('writes the flag back to localStorage', () => {
    const { flag, scope } = setup('test.flag.write')
    flag.value = false
    expect(window.localStorage.getItem('test.flag.write')).toBe('0')
    flag.value = true
    expect(window.localStorage.getItem('test.flag.write')).toBe('1')
    scope.stop()
  })

  it('degrades silently when storage throws', () => {
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied')
    })
    const { flag, scope } = setup('test.flag.denied')
    expect(flag.value).toBe(true)
    expect(() => {
      flag.value = false
    }).not.toThrow()
    expect(flag.value).toBe(false)
    scope.stop()
    getItem.mockRestore()
    setItem.mockRestore()
  })
})

describe('usePersistentFlag 同步', () => {
  it('同 key 的多个实例互相同步（镜像头/设置页共用同一开关）', () => {
    const first = setup('test.flag.sync')
    const second = setup('test.flag.sync')
    expect(first.flag.value).toBe(true)
    first.flag.value = false
    expect(second.flag.value).toBe(false)
    expect(window.localStorage.getItem('test.flag.sync')).toBe('0')
    second.flag.value = true
    expect(first.flag.value).toBe(true)
    expect(window.localStorage.getItem('test.flag.sync')).toBe('1')
    first.scope.stop()
    second.scope.stop()
  })

  it('跨标签页 storage 事件会同步', () => {
    const { flag, scope } = setup('test.flag.storage-event')
    window.localStorage.setItem('test.flag.storage-event', '0')
    window.dispatchEvent(new StorageEvent('storage', { key: 'test.flag.storage-event', newValue: '0' }))
    expect(flag.value).toBe(false)
    window.dispatchEvent(new StorageEvent('storage', { key: 'test.flag.storage-event', newValue: '1' }))
    expect(flag.value).toBe(true)
    window.dispatchEvent(new StorageEvent('storage', { key: 'test.flag.other', newValue: '0' }))
    expect(flag.value).toBe(true)
    scope.stop()
  })
})
