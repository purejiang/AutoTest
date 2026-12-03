import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { RecordingEvent } from '@/types/api'

import RecordingPathOverlay from './RecordingPathOverlay.vue'

function event(seq: number, kind: string, payload: RecordingEvent['payload']): RecordingEvent {
  return {
    seq,
    kind,
    payload,
    confidence: 'high',
    created_at: `2026-12-02T10:00:0${seq}Z`,
  }
}

const events = [
  event(1, 'tap', { x: 100, y: 200 }),
  event(2, 'swipe', {
    from: { x: 10, y: 20 },
    to: { x: 30, y: 40 },
    path: [
      { x: 10, y: 20 },
      { x: 20, y: 30 },
      { x: 30, y: 40 },
    ],
  }),
  event(3, 'key', { x: null, y: null }),
]

const rect = { left: 10, top: 20, width: 300, height: 400 }

function mountOverlay(props: Record<string, unknown> = {}) {
  return mount(RecordingPathOverlay, {
    props: {
      events,
      screen: [1080, 2400],
      rect,
      selectedSeq: 2,
      activeSeq: 1,
      ...props,
    },
  })
}

describe('RecordingPathOverlay', () => {
  it('draws event dots, the operation trail, swipe path and the selected label', () => {
    const wrapper = mountOverlay()
    const svg = wrapper.find('.recording-path-overlay')
    expect(svg.exists()).toBe(true)
    expect(svg.attributes('viewBox')).toBe('0 0 1080 2400')
    expect(svg.attributes('style')).toContain('left: 10px')
    expect(svg.attributes('style')).toContain('width: 300px')

    expect(wrapper.findAll('.path-dot')).toHaveLength(2)
    expect(wrapper.find('.path-trail').exists()).toBe(true)
    expect(wrapper.findAll('.path-swipe')).toHaveLength(1)
    expect(wrapper.find('.path-swipe').classes()).toContain('is-selected')
    expect(wrapper.find('.path-ring.is-selected').exists()).toBe(true)
    expect(wrapper.find('.path-ring.is-active').exists()).toBe(true)
    expect(wrapper.find('.path-label').text()).toBe('#2 滑动')
  })

  it('renders nothing without a usable screen or rect', () => {
    expect(mountOverlay({ screen: null }).find('.recording-path-overlay').exists()).toBe(false)
    expect(
      mountOverlay({ rect: { left: 0, top: 0, width: 0, height: 0 } })
        .find('svg')
        .exists(),
    ).toBe(false)
  })

  it('skips events without coordinates', () => {
    const wrapper = mountOverlay({ events: [event(9, 'key', { x: null, y: null })] })
    expect(wrapper.findAll('.path-dot')).toHaveLength(0)
    expect(wrapper.find('.path-trail').exists()).toBe(false)
  })

  it('does not duplicate the active ring when it is the selected event', () => {
    const wrapper = mountOverlay({ activeSeq: 2 })
    expect(wrapper.findAll('.path-ring.is-active')).toHaveLength(0)
  })
})
