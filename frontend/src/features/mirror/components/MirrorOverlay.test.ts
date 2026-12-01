import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import MirrorOverlay, { type MirrorOverlayBox } from './MirrorOverlay.vue'

const boxes: MirrorOverlayBox[] = [
  { key: '0', label: '[Root]', x1: 0, y1: 0, x2: 1080, y2: 2400, depth: 0 },
  { key: '0-0', label: '[Button] 登录', x1: 100, y1: 200, x2: 300, y2: 260, clickable: true, depth: 1 },
]

describe('MirrorOverlay', () => {
  it('renders boxes and highlights selected/hovered labels', () => {
    const wrapper = mount(MirrorOverlay, {
      props: { boxes, viewBox: '0 0 1080 2400', selectedKey: '0-0', hoveredKey: '0' },
    })
    expect(wrapper.findAll('.overlay-box')).toHaveLength(2)
    expect(wrapper.find('.overlay-box.selected').exists()).toBe(true)
    expect(wrapper.find('.overlay-box.clickable').exists()).toBe(true)
    expect(wrapper.findAll('.overlay-label')).toHaveLength(2)
  })

  it('emits hover and select for interactive boxes', async () => {
    const wrapper = mount(MirrorOverlay, { props: { boxes, viewBox: '0 0 1080 2400' } })
    const box = wrapper.findAll('.overlay-box')[1]
    await box.trigger('pointerenter')
    expect(wrapper.emitted('hover')?.[0]).toEqual(['0-0'])
    await box.trigger('click')
    expect(wrapper.emitted('select')?.[0]).toEqual(['0-0'])
  })

  it('does not emit when not interactive', async () => {
    const wrapper = mount(MirrorOverlay, {
      props: { boxes, viewBox: '0 0 1080 2400', interactive: false },
    })
    await wrapper.findAll('.overlay-box')[0].trigger('click')
    expect(wrapper.emitted('select')).toBeUndefined()
  })
})
