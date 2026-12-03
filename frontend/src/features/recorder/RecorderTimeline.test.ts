import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { RecordingTimeline } from './lib/recordingVideo'

import RecorderTimeline from './RecorderTimeline.vue'

const timeline: RecordingTimeline = {
  segments: [],
  totalMs: 64_000,
  events: [
    { event: { seq: 1 } as never, contentMs: 1_200, percent: (1.2 / 64) * 100, segmentIndex: null },
    { event: { seq: 2 } as never, contentMs: 4_800, percent: (4.8 / 64) * 100, segmentIndex: null },
    { event: { seq: 3 } as never, contentMs: 32_000, percent: 50, segmentIndex: null },
  ],
}

function mountTimeline(props: Record<string, unknown> = {}) {
  return mount(RecorderTimeline, {
    props: { timeline, currentMs: 0, speed: 1, playing: false, ...props },
  })
}

describe('RecorderTimeline', () => {
  it('renders the playhead time, event marks and five ruler labels', () => {
    const wrapper = mountTimeline({ currentMs: 16_000 })
    expect(wrapper.find('.tl-time').text()).toBe('00:16 / 01:04')
    expect(wrapper.findAll('.ev')).toHaveLength(3)
    expect(wrapper.findAll('.ruler span').map((node) => node.text())).toEqual([
      '00:00',
      '00:16',
      '00:32',
      '00:48',
      '01:04',
    ])
    expect((wrapper.find('.ph').element as HTMLElement).style.left).toBe('25%')
  })

  it('emits seek on click and arrow keys', async () => {
    const wrapper = mountTimeline()
    const track = wrapper.find('.timeline')
    const element = track.element as HTMLElement & { setPointerCapture?: () => void }
    element.setPointerCapture = () => undefined
    element.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 100, height: 46, right: 100, bottom: 46, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
    await track.trigger('pointerdown', { clientX: 50, buttons: 1 })
    expect(wrapper.emitted('seek')?.[0]).toEqual([32_000])

    await track.trigger('keydown', { key: 'ArrowRight' })
    expect(wrapper.emitted('seek')?.[1]).toEqual([1_000])
    await track.trigger('keydown', { key: 'End' })
    expect(wrapper.emitted('seek')?.[2]).toEqual([64_000])
  })

  it('switches speed through the 1x / 2x segmented control', async () => {
    const wrapper = mountTimeline()
    const speedButtons = wrapper.findAll('.tl-speed button')
    expect(speedButtons).toHaveLength(2)
    await speedButtons[1]!.trigger('click')
    expect(wrapper.emitted('update:speed')?.[0]).toEqual([2])
    await wrapper.find('.timeline').trigger('keydown', { key: ' ' })
    expect(wrapper.emitted('toggle-play')).toHaveLength(1)
  })
})