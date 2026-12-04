import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { RecordingEvent } from '@/types/api'

import ScreenshotPreviewDialog from './ScreenshotPreviewDialog.vue'

function event(kind: string, payload: Record<string, unknown>): RecordingEvent {
  return {
    seq: 12,
    kind,
    payload,
    confidence: 'high',
    created_at: '2026-12-02T10:00:00.000Z',
  }
}

const screen = { width: 1200, height: 2670 }

function mountDialog(props: Record<string, unknown> = {}) {
  return mount(ScreenshotPreviewDialog, {
    props: {
      open: true,
      url: '/artifacts/recordings/rec_x/shots/0012.jpg',
      event: event('tap', { x: 600, y: 1335 }),
      screen,
      ...props,
    },
    global: { stubs: { Teleport: true } },
  })
}

describe('ScreenshotPreviewDialog', () => {
  it('renders the image and a tap marker in the event coordinate space', () => {
    const wrapper = mountDialog()
    expect(wrapper.find('.shot-preview-img').attributes('src')).toContain('0012.jpg')
    const rings = wrapper.findAll('.mark-ring')
    expect(rings).toHaveLength(1)
    expect(rings[0]!.classes()).toContain('tone-tap')
    // 没有自然尺寸时用事件坐标空间：圆心 = 事件坐标
    expect(rings[0]!.attributes('cx')).toBe('600')
    expect(rings[0]!.attributes('cy')).toBe('1335')
  })

  it('draws start / end circles and a connecting line for swipes', () => {
    const wrapper = mountDialog({
      event: event('swipe', { from: { x: 200, y: 400 }, to: { x: 900, y: 2000 } }),
    })
    const rings = wrapper.findAll('.mark-ring')
    expect(rings).toHaveLength(2)
    expect(rings[0]!.classes()).toContain('tone-tap')
    expect(rings[1]!.classes()).toContain('tone-end')
    expect(wrapper.find('.mark-line').exists()).toBe(true)
  })

  it('skips the overlay when the screenshot already has baked markers', () => {
    const wrapper = mountDialog({
      event: event('tap', { x: 600, y: 1335, screenshot_annotated: true }),
      annotated: true,
    })
    expect(wrapper.find('.shot-preview-img').exists()).toBe(true)
    expect(wrapper.findAll('.mark-ring')).toHaveLength(0)
  })

  it('closes on backdrop click, close button and Escape', async () => {
    const wrapper = mountDialog()
    await wrapper.find('.shot-preview').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
    await wrapper.find('.shot-preview-close').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(2)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(wrapper.emitted('close')).toHaveLength(3)
  })

  it('renders nothing when closed', () => {
    const wrapper = mountDialog({ open: false })
    expect(wrapper.find('.shot-preview').exists()).toBe(false)
  })
})
