import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import HierarchyOverlay, { type HierarchyOverlayBox } from './HierarchyOverlay.vue'
import { depthColor } from './lib/hierarchy'

const boxes: HierarchyOverlayBox[] = [
  { key: '0', label: '[Root]', x: 0, y: 0, width: 1080, height: 2400, depth: 0 },
  { key: '0-0', label: '[Button] 登录', x: 100, y: 200, width: 200, height: 60, clickable: true, depth: 1 },
  { key: '0-1', label: '[TextView] 标题', x: 100, y: 300, width: 200, height: 40, depth: 1 },
  { key: '0-2', label: '[隐藏]', x: 100, y: 400, width: 200, height: 40, depth: 1, visible: false },
  { key: '0-3', label: '[零宽]', x: 100, y: 500, width: 0, height: 40, depth: 2 },
]

function mountOverlay(props: Record<string, unknown> = {}) {
  return mount(HierarchyOverlay, {
    props: { boxes, viewBox: '0 0 1080 2400', ...props },
  })
}

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect
}

describe('HierarchyOverlay', () => {
  it('renders one rect per non-empty box (hidden nodes stay as faint frames)', () => {
    const wrapper = mountOverlay()
    const rects = wrapper.findAll('.overlay-box')
    expect(rects).toHaveLength(4)
    expect(rects.map((node) => node.attributes('data-key'))).toEqual(['0', '0-0', '0-1', '0-2'])
    expect(rects[0]?.attributes('x')).toBe('0')
    expect(rects[1]?.attributes('x')).toBe('100')
    expect(rects[1]?.attributes('width')).toBe('200')
    expect(rects[3]?.classes()).toContain('invisible')
  })

  it('uses depth colors / clickable opacity / nested dashes by default', () => {
    const wrapper = mountOverlay()
    const rects = wrapper.findAll('.overlay-box')
    expect(rects[0]?.attributes('stroke')).toBe(depthColor(0))
    expect(rects[1]?.attributes('stroke')).toBe(depthColor(1))
    expect(rects[1]?.attributes('stroke-opacity')).toBe('0.9')
    expect(rects[1]?.attributes('fill')).toBe(depthColor(1))
    expect(rects[1]?.classes()).toContain('clickable')
    expect(rects[1]?.classes()).toContain('nested')
    expect(rects[0]?.classes()).not.toContain('nested')
    expect(rects[2]?.attributes('stroke-opacity')).toBe('0.42')
    expect(rects[3]?.attributes('stroke-opacity')).toBe('0.2')
  })

  it('falls back to --accent strokes when depthColors is off', () => {
    const wrapper = mountOverlay({ depthColors: false })
    expect(wrapper.findAll('.overlay-box')[0]?.attributes('stroke')).toBe('var(--accent)')
  })

  it('marks selected / hovered boxes with the accent classes', () => {
    const wrapper = mountOverlay({ selectedKey: '0', hoveredKey: '0-0' })
    const rects = wrapper.findAll('.overlay-box')
    expect(rects[0]?.classes()).toContain('selected')
    expect(rects[1]?.classes()).toContain('hovered')
    expect(rects[2]?.classes()).not.toContain('hovered')
  })

  it('labels only selected / hovered boxes in the default labelMode', () => {
    const wrapper = mountOverlay({ selectedKey: '0-0', hoveredKey: '0-1' })
    expect(wrapper.findAll('.overlay-label').map((node) => node.text())).toEqual([
      '[Button] 登录',
      '[TextView] 标题',
    ])
  })

  it('renders no labels with labelMode=none and limits them with maxLabels', () => {
    expect(mountOverlay({ labelMode: 'none', selectedKey: '0-0' }).findAll('.overlay-label')).toHaveLength(0)
    expect(mountOverlay({ labelMode: 'all', maxLabels: 2 }).findAll('.overlay-label')).toHaveLength(2)
    expect(mountOverlay({ labelMode: 'all', maxLabels: 1 }).findAll('.overlay-label')).toHaveLength(1)
  })

  it('draws a crosshair across the whole viewBox', () => {
    const wrapper = mountOverlay({ crosshair: { x: 100, y: 200 } })
    const lines = wrapper.findAll('.overlay-crosshair')
    expect(lines).toHaveLength(2)
    expect(lines[0]?.attributes('x1')).toBe('100')
    expect(lines[0]?.attributes('x2')).toBe('100')
    expect(lines[0]?.attributes('y2')).toBe('2400')
    expect(lines[1]?.attributes('y1')).toBe('200')
    expect(lines[1]?.attributes('x2')).toBe('1080')
    expect(mountOverlay().findAll('.overlay-crosshair')).toHaveLength(0)
  })

  it('emits hover / pointer / select for interactive boxes', async () => {
    const wrapper = mountOverlay()
    const box = wrapper.findAll('.overlay-box')[1]!
    await box.trigger('pointerenter')
    expect(wrapper.emitted('hover')?.[0]).toEqual(['0-0'])
    await box.trigger('pointerleave')
    expect(wrapper.emitted('hover')?.[1]).toEqual([null])
    await box.trigger('pointermove', { clientX: 12, clientY: 34 })
    expect(wrapper.emitted('pointer')?.[0]).toEqual([{ clientX: 12, clientY: 34, type: 'move' }])
    await box.trigger('click', { clientX: 12, clientY: 34 })
    expect(wrapper.emitted('select')?.[0]?.[0]).toBe('0-0')
    expect(wrapper.emitted('pointer')?.[1]).toEqual([{ clientX: 12, clientY: 34, type: 'click' }])
  })

  it('does not emit when interactive is off', async () => {
    const wrapper = mountOverlay({ interactive: false })
    expect(wrapper.find('svg').classes()).not.toContain('interactive')
    const box = wrapper.findAll('.overlay-box')[1]!
    await box.trigger('pointerenter')
    await box.trigger('click')
    expect(wrapper.emitted('hover')).toBeUndefined()
    expect(wrapper.emitted('select')).toBeUndefined()
  })

  it('fills the parent when there is no target, and aligns to the target rect otherwise', async () => {
    const filled = mountOverlay()
    expect(filled.find('svg').classes()).toContain('is-filling')
    const filledStyle = filled.find('svg').attributes('style') ?? ''
    expect(filledStyle).not.toMatch(/width|height|left|top/)

    const target = document.createElement('div')
    Object.defineProperty(target, 'clientWidth', { value: 300, configurable: true })
    Object.defineProperty(target, 'clientHeight', { value: 600, configurable: true })
    target.getBoundingClientRect = () => rect(50, 20, 300, 600)

    const wrapper = mountOverlay({ target })
    const svg = wrapper.find('svg')
    expect(svg.classes()).not.toContain('is-filling')
    ;(wrapper.element as HTMLElement).getBoundingClientRect = () => rect(0, 0, 400, 800)
    window.dispatchEvent(new Event('resize'))
    await flushPromises()

    const style = (svg.element as SVGSVGElement).style
    expect(style.left).toBe('50px')
    expect(style.top).toBe('20px')
    expect(style.width).toBe('300px')
    expect(style.height).toBe('600px')
  })
})
