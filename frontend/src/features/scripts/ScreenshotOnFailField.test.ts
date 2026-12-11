import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import ScreenshotOnFailField from './ScreenshotOnFailField.vue'

const passthrough = { template: '<div><slot name="label" /><slot /></div>' }
const switchStub = {
  name: 'ElSwitch',
  props: { modelValue: Boolean, disabled: Boolean },
  emits: ['update:modelValue'],
  template:
    '<button class="fake-switch" :data-on="String(modelValue)" :data-disabled="String(disabled)" @click="$emit(\'update:modelValue\', !modelValue)" />',
}

function mountField(props: Record<string, unknown> = {}) {
  return mount(ScreenshotOnFailField, {
    props: { value: true, ...props },
    global: {
      stubs: { 'el-form-item': passthrough, 'el-switch': switchStub, HelpTip: true },
    },
  })
}

describe('ScreenshotOnFailField', () => {
  it('开启/关闭时显示对应状态文案，点击发出变更', async () => {
    const wrapper = mountField({ value: true, testId: 'node-screenshot' })
    expect(wrapper.find('.hint').text()).toBe('失败时保存截图')
    await wrapper.find('[data-test="node-screenshot"]').trigger('click')
    expect(wrapper.emitted('update:value')?.[0]).toEqual([false])
  })

  it('blocked 时置灰并说明不生效', () => {
    const wrapper = mountField({ value: false, blocked: true })
    expect(wrapper.find('.fake-switch').attributes('data-disabled')).toBe('true')
    expect(wrapper.text()).toContain('脚本已关闭失败截图，此开关不生效')
  })

  it('额外 hint 常显（脚本侧「节点里单独开启才生效」）', () => {
    const wrapper = mountField({ value: true, hint: '节点里单独开启才生效。' })
    expect(wrapper.text()).toContain('节点里单独开启才生效。')
  })
})
