import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import MirrorRunHint from './MirrorRunHint.vue'
import type { RunHintPlacement } from '../lib/runHintPlacement'

const elIconStub = { template: '<span class="el-icon"><slot /></span>' }

const LOCKED_TEXT = '脚本运行中 · 镜像已锁定，暂停后可手动干预'
const PAUSED_TEXT = '脚本已暂停 · 手动干预开启（操作会留痕）'

function mountHint(placement: RunHintPlacement, mode: 'locked' | 'paused' = 'locked') {
  return mount(MirrorRunHint, {
    props: { mode, placement },
    global: { stubs: { 'el-icon': elIconStub } },
  })
}

describe('MirrorRunHint', () => {
  it('renders the original locked copy in the bottom pill', () => {
    const wrapper = mountHint({ kind: 'pill', edge: 'bottom', x: 500, y: 740 })
    const hint = wrapper.find('.mirror-run-hint')
    expect(hint.exists()).toBe(true)
    expect(hint.classes()).toContain('is-pill')
    expect(hint.classes()).toContain('is-bottom')
    expect(hint.attributes('style')).toContain('left: 500px')
    expect(hint.attributes('style')).toContain('top: 740px')
    expect(wrapper.find('.mirror-run-hint-text').text()).toBe(LOCKED_TEXT)
    expect(wrapper.find('.mirror-run-hint-icon').exists()).toBe(true)
  })

  it('renders the same copy vertically in the side strip', () => {
    const wrapper = mountHint({ kind: 'strip', edge: 'right', x: 825, y: 300 })
    const hint = wrapper.find('.mirror-run-hint')
    expect(hint.classes()).toContain('is-strip')
    expect(hint.classes()).toContain('is-right')
    expect(wrapper.find('.mirror-run-hint-text').text()).toBe(LOCKED_TEXT)
    expect(wrapper.find('.mirror-run-hint-icon').exists()).toBe(true)
  })

  it('renders the outside bar without absolute positioning', () => {
    const wrapper = mountHint({ kind: 'bar' })
    const hint = wrapper.find('.mirror-run-hint')
    expect(hint.classes()).toContain('is-bar')
    expect(hint.attributes('style')).toBeUndefined()
    expect(wrapper.find('.mirror-run-hint-text').text()).toBe(LOCKED_TEXT)
  })

  it('uses the original paused copy and amber state', () => {
    const wrapper = mountHint({ kind: 'pill', edge: 'top', x: 200, y: 40 }, 'paused')
    const hint = wrapper.find('.mirror-run-hint')
    expect(hint.classes()).toContain('is-paused')
    expect(wrapper.find('.mirror-run-hint-text').text()).toBe(PAUSED_TEXT)
  })

  it('renders nothing when hidden', () => {
    const wrapper = mountHint({ kind: 'hidden' })
    expect(wrapper.find('.mirror-run-hint').exists()).toBe(false)
  })
})
