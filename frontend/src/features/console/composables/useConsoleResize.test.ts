import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, ref } from 'vue'

import { CONSOLE_WIDTH_STORAGE_KEYS } from '../lib/consoleLayout'
import { useConsoleResize } from './useConsoleResize'

const Harness = defineComponent({
  setup() {
    const gridRef = ref<HTMLElement | null>(null)
    const resize = useConsoleResize(gridRef)
    return { gridRef, ...resize }
  },
  template: `
    <div ref="gridRef" class="grid" :style="gridStyle" :class="{ resizing: resizing !== null }">
      <div
        class="left-resizer"
        @pointerdown="startDrag('left', $event)"
        @pointermove="onDragMove"
        @pointerup="endDrag"
        @pointercancel="endDrag"
        @dblclick="resetWidth('left')"
        @keydown="onResizerKeydown('left', $event)"
      />
      <div
        class="right-resizer"
        @pointerdown="startDrag('right', $event)"
        @pointermove="onDragMove"
        @pointerup="endDrag"
        @pointercancel="endDrag"
        @dblclick="resetWidth('right')"
        @keydown="onResizerKeydown('right', $event)"
      />
    </div>
  `,
})

function pointerEvent(type: string, init: Record<string, unknown> = {}) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.assign(event, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 0, ...init })
  return event
}

describe('useConsoleResize', () => {
  beforeEach(() => {
    window.localStorage.clear()
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false })),
    )
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      width: 2000,
      height: 800,
      top: 0,
      left: 0,
      right: 2000,
      bottom: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect)
  })

  afterEach(() => {
    window.localStorage.clear()
  })

  it('drags the left boundary and persists the width on release', async () => {
    window.localStorage.setItem(CONSOLE_WIDTH_STORAGE_KEYS.left, '300')
    const wrapper = mount(Harness)
    await wrapper.vm.$nextTick()
    const grid = wrapper.find('.grid')
    expect(grid.attributes('style')).toContain('--console-left: 300px')

    const handle = wrapper.find('.left-resizer').element
    handle.dispatchEvent(pointerEvent('pointerdown', { clientX: 500 }))
    handle.dispatchEvent(pointerEvent('pointermove', { clientX: 560 }))
    await wrapper.vm.$nextTick()
    expect(grid.attributes('style')).toContain('--console-left: 360px')
    expect(window.localStorage.getItem(CONSOLE_WIDTH_STORAGE_KEYS.left)).toBe('300')

    handle.dispatchEvent(pointerEvent('pointerup', { clientX: 560 }))
    await wrapper.vm.$nextTick()
    expect(window.localStorage.getItem(CONSOLE_WIDTH_STORAGE_KEYS.left)).toBe('360')
  })

  it('drags the right boundary, supports keyboard nudging and double-click reset', async () => {
    window.localStorage.setItem(CONSOLE_WIDTH_STORAGE_KEYS.right, '400')
    const wrapper = mount(Harness)
    await wrapper.vm.$nextTick()
    const grid = wrapper.find('.grid')

    // 左栏未自定义：不应出现内联变量（继续跟随 CSS 响应式默认值）
    expect(grid.attributes('style') ?? '').not.toContain('--console-left')

    // 右侧手柄向左拖动 60 → 右栏加宽 60
    const rightHandle = wrapper.find('.right-resizer')
    ;(rightHandle.element as HTMLElement).dispatchEvent(pointerEvent('pointerdown', { clientX: 900 }))
    ;(rightHandle.element as HTMLElement).dispatchEvent(pointerEvent('pointermove', { clientX: 840 }))
    await wrapper.vm.$nextTick()
    expect(grid.attributes('style')).toContain('--console-right: 460px')
    ;(rightHandle.element as HTMLElement).dispatchEvent(pointerEvent('pointerup', { clientX: 840 }))

    // 键盘 ArrowLeft 让右栏再宽 16px
    await rightHandle.trigger('keydown', { key: 'ArrowLeft' })
    expect(grid.attributes('style')).toContain('--console-right: 476px')

    // 双击恢复默认（移除内联变量）
    await rightHandle.trigger('dblclick')
    expect(grid.attributes('style') ?? '').not.toContain('--console-right')
    expect(window.localStorage.getItem(CONSOLE_WIDTH_STORAGE_KEYS.right)).toBeNull()
  })
})
