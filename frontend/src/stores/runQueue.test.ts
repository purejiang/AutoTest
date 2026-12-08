import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'

import { useRunQueueStore } from './runQueue'

describe('runQueue store', () => {
  beforeEach(() => {
    window.localStorage.clear()
    setActivePinia(createPinia())
  })

  it('selects the current queue item so run variables follow execution', () => {
    const queue = useRunQueueStore()
    queue.add([
      { scriptId: 's1', scriptName: '脚本一', stepCount: 2 },
      { scriptId: 's2', scriptName: '脚本二', stepCount: 3 },
    ])
    const [first, second] = queue.items
    expect(first && second).toBeTruthy()

    queue.setCurrent(second!.uid)
    expect(queue.currentUid).toBe(second!.uid)
    expect(queue.selectedUid).toBe(second!.uid)
    expect(queue.selectedItem?.scriptId).toBe('s2')
  })

  it('clearing the current item keeps the user selection', () => {
    const queue = useRunQueueStore()
    queue.add([
      { scriptId: 's1', scriptName: '脚本一' },
      { scriptId: 's2', scriptName: '脚本二' },
    ])
    const second = queue.items[1]!
    queue.select(second.uid)
    queue.setCurrent(null)
    expect(queue.selectedUid).toBe(second.uid)
    expect(queue.currentUid).toBeNull()
  })
})
