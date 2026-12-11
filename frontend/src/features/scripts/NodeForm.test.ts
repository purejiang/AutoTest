import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { NodeType, StepNode } from '@/types/api'

import NodeForm from './NodeForm.vue'
import { createStep } from './nodeDefaults'

const passthrough = { template: '<div><slot /></div>' }
const switchStub = {
  name: 'ElSwitch',
  props: {
    modelValue: { type: Boolean, default: false },
    disabled: { type: Boolean, default: false },
  },
  emits: ['update:modelValue'],
  template:
    '<button class="fake-switch" :data-on="String(modelValue)" :data-disabled="String(disabled)" @click="$emit(\'update:modelValue\', !modelValue)" />',
}
const numberStub = {
  name: 'ElInputNumber',
  props: { modelValue: { type: Number, default: null }, disabled: { type: Boolean, default: false } },
  template: '<input class="fake-number" :value="modelValue" :disabled="disabled" />',
}
const selectStub = {
  name: 'ElSelect',
  props: { modelValue: { type: [String, Array], default: null } },
  emits: ['update:modelValue'],
  template: '<div class="fake-select"><slot /></div>',
}
const optionStub = {
  name: 'ElOption',
  props: { label: { type: String, default: '' }, value: { type: String, default: '' } },
  template: '<span class="fake-option">{{ label }}</span>',
}
const buttonStub = {
  name: 'ElButton',
  emits: ['click'],
  template: '<button class="fake-button" @click="$emit(\'click\')"><slot /></button>',
}

function makeNodes(partial: Partial<StepNode> = {}, type: NodeType = 'click') {
  const first = { ...createStep(type, []), ...partial }
  const second = { ...createStep('wait', [first.id]), name: '等待收尾' }
  return { first, second, steps: [first, second] }
}

function mountForm(
  partial: Partial<StepNode> = {},
  props: {
    defaultOnFail?: 'abort' | 'continue'
    defaultRetry?: { count: number; interval_ms: number } | null
    scriptScreenshotOnFail?: boolean
  } = {},
  type: NodeType = 'click',
  extraStubs: Record<string, unknown> = {},
) {
  const { first, steps } = makeNodes(partial, type)
  return mount(NodeForm, {
    props: {
      node: first,
      steps,
      defaultOnFail: props.defaultOnFail ?? 'abort',
      defaultTimeoutMs: 8000,
      defaultDelayBeforeMs: 0,
      defaultDelayAfterMs: 0,
      defaultRetry: props.defaultRetry ?? null,
      scriptScreenshotOnFail: props.scriptScreenshotOnFail ?? true,
    },
    global: {
      stubs: {
        'el-form': passthrough,
        'el-form-item': passthrough,
        'el-collapse': passthrough,
        'el-collapse-item': passthrough,
        'el-alert': passthrough,
        'el-input': true,
        'el-input-number': numberStub,
        'el-select': selectStub,
        'el-option': optionStub,
        'el-switch': switchStub,
        'el-button': buttonStub,
        HelpTip: true,
        ParamsEditor: true,
        WhenEditor: true,
        ...extraStubs,
      },
    },
  })
}

describe('NodeForm 失败处理', () => {
  it('脚本默认重试开启时，节点显示为继承+开关开，而不是关着+一行文案', () => {
    const wrapper = mountForm({ retry: null }, { defaultRetry: { count: 1, interval_ms: 1000 } })

    const retrySwitch = wrapper.find('[data-test="node-retry"]')
    expect(retrySwitch.attributes('data-on')).toBe('true')
    expect(wrapper.text()).toContain('继承脚本默认')
    expect(wrapper.find('[data-test="retry-count"]').attributes('value')).toBe('1')
    expect(wrapper.find('[data-test="retry-interval"]').attributes('value')).toBe('1000')
    expect(wrapper.text()).toContain('失败 → 继承脚本默认：重试 1 次')
  })

  it('关闭继承的重试会写成显式 count 0，而不是回到 null', async () => {
    const wrapper = mountForm({ retry: null }, { defaultRetry: { count: 1, interval_ms: 1000 } })

    await wrapper.find('[data-test="node-retry"]').trigger('click')

    const changed = wrapper.emitted('change')?.at(-1)?.[0] as StepNode
    expect(changed.retry).toEqual({ count: 0, interval_ms: 1000 })
  })

  it('节点显式关闭时显示已覆盖，并可恢复继承', async () => {
    const wrapper = mountForm(
      { retry: { count: 0, interval_ms: 1000 } },
      { defaultRetry: { count: 2, interval_ms: 500 } },
    )

    expect(wrapper.find('[data-test="node-retry"]').attributes('data-on')).toBe('false')
    expect(wrapper.text()).toContain('已覆盖：不重试')
    await wrapper.find('[data-test="retry-restore"]').trigger('click')

    const changed = wrapper.emitted('change')?.at(-1)?.[0] as StepNode
    expect(changed.retry).toBeNull()
  })

  it('失败策略把继承值直接写进选项，不再在右侧重复一行', () => {
    const wrapper = mountForm({ on_fail: null }, { defaultOnFail: 'continue' })

    expect(wrapper.text()).toContain('继承脚本默认（继续下一步）')
    expect(wrapper.text()).toContain('继承脚本默认：继续下一步')
  })

  it('goto 标为高级并显示目标节点', () => {
    const wrapper = mountForm(
      { on_fail: { action: 'goto', target_id: '' } },
      { defaultOnFail: 'abort' },
    )

    expect(wrapper.text()).toContain('goto（跳转到节点，高级）')
    expect(wrapper.find('[data-test="goto-target"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('重入会重置后续重试计数')
  })

  it('wait 等待元素的显式节点超时小于等待 + 2s 时给出截断提醒', () => {
    const wrapper = mountForm(
      {
        timeout_ms: 5000,
        params: {
          mode: 'until',
          target: { by: 'text', value: '登录', index: 0 },
          state: 'visible',
          timeout_ms: 5000,
          interval_ms: 350,
        },
      },
      {},
      'wait',
    )

    expect(wrapper.text()).toContain('等待超时 + 2s（7000ms）')
    expect(wrapper.text()).toContain('建议留空或调到')
  })

  it('脚本关闭失败截图时，节点开关置灰并说明不生效', () => {
    const wrapper = mountForm({ screenshot_on_fail: true }, { scriptScreenshotOnFail: false })

    const shot = wrapper.find('[data-test="node-screenshot"]')
    expect(shot.attributes('data-disabled')).toBe('true')
    expect(shot.attributes('data-on')).toBe('false')
    expect(wrapper.text()).toContain('脚本已关闭失败截图，此开关不生效')
  })
})

describe('NodeForm 排版：分区与去重', () => {
  it('节点类型不再作为表单字段重复出现（类型在面板头与左列表）', () => {
    const labelStub = {
      props: ['label'],
      template: '<div class="fi" :data-label="label"><slot name="label" /><slot /></div>',
    }
    const wrapper = mountForm({}, {}, 'click', { 'el-form-item': labelStub })
    const labels = wrapper.findAll('.fi').map((node) => node.attributes('data-label'))
    expect(labels).toContain('节点名称')
    expect(labels).toContain('备注')
    // 启用开关挪到节点卡片头（NodePaneHead），节点 ID 挪到标题栏第二行
    expect(labels).not.toContain('启用节点')
    expect(labels).not.toContain('节点 ID')
    expect(labels).not.toContain('节点类型')
  })

  it('子脚本的传参规则收进分区标题旁的 HelpTip，表单里只留一句可见规则', () => {
    const helpStub = {
      props: ['text'],
      template: '<span class="help-tip" :data-text="text" />',
    }
    const wrapper = mountForm({}, {}, 'sub_script', { HelpTip: helpStub })

    const help = wrapper
      .findAll('.help-tip')
      .map((node) => node.attributes('data-text') ?? '')
      .join('\n')
    expect(help).toContain('子脚本只接收')
    expect(help).toContain('重试会从子脚本第一步重跑')
  })
})

describe('NodeForm 卡片头的定位方式切换', () => {
  it('点击节点在分区标题右侧渲染切换，并写回 params.target', async () => {
    const wrapper = mountForm({ params: { target: { by: 'text', value: '登录', index: 0 } } })
    const switchTabs = wrapper.findAll('.section-mode-switch .app-tabs__tab')
    expect(switchTabs).toHaveLength(2)
    expect(switchTabs[1]!.text()).toBe('坐标定位')

    await switchTabs[1]!.trigger('click')
    const changed = wrapper.emitted('change')?.at(-1)?.[0] as StepNode
    expect(changed.params.target).toMatchObject({ by: 'point', value: '登录', index: 0, x: 0, y: 0 })
  })

  it('固定等待节点没有主目标，不渲染切换', () => {
    const { first, steps } = makeNodes(
      { type: 'wait', params: { mode: 'sleep', ms: 1000 } },
      'wait',
    )
    const wrapper = mount(NodeForm, {
      props: {
        node: first,
        steps,
        defaultOnFail: 'abort',
        defaultTimeoutMs: 8000,
        defaultDelayBeforeMs: 0,
        defaultDelayAfterMs: 0,
        defaultRetry: null,
        scriptScreenshotOnFail: true,
      },
      global: {
        stubs: {
          'el-form': passthrough,
          'el-form-item': passthrough,
          'el-collapse': passthrough,
          'el-collapse-item': passthrough,
          'el-input': true,
          'el-input-number': numberStub,
          'el-select': selectStub,
          'el-option': optionStub,
          'el-switch': switchStub,
          'el-button': buttonStub,
          HelpTip: true,
          ParamsEditor: true,
          WhenEditor: true,
        },
      },
    })
    expect(wrapper.find('.section-mode-switch').exists()).toBe(false)
  })
})
