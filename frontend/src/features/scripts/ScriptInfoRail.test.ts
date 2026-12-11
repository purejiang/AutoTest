import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

import type { Script, ScriptData } from '@/types/api'

import ScriptInfoRail from './ScriptInfoRail.vue'

vi.mock('@/api/runs', async () => {
  const { ref: vueRef } = await import('vue')
  return {
    useRuns: () => ({
      data: vueRef({ items: [] }),
      isLoading: vueRef(false),
      isError: vueRef(false),
    }),
  }
})

vi.mock('@/api/projects', async () => {
  const { ref: vueRef } = await import('vue')
  return { useProjects: () => ({ data: vueRef([]) }) }
})

vi.mock('@/api/scripts', async () => {
  const { ref: vueRef } = await import('vue')
  return {
    useUpdateScript: () => ({ mutateAsync: vi.fn(), isPending: vueRef(false) }),
  }
})

const push = vi.fn()
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))

function makeScript(partial: Partial<Script> = {}): Script {
  return {
    id: 'dace279f4982438c83927b21ddecbd89',
    name: 'K5全流程',
    notes: '',
    source: 'manual',
    project_id: null,
    enabled: true,
    schema_version: 1,
    data: {} as Script['data'],
    created_at: null,
    updated_at: new Date().toISOString(),
    ...partial,
  }
}

function makeDraft(partial: Partial<ScriptData> = {}): ScriptData {
  return {
    schema_version: 1,
    name: 'K5全流程',
    notes: '',
    variables: { account: '' },
    settings: {} as ScriptData['settings'],
    defaults: { retry: null },
    steps: [],
    ...partial,
  }
}

function mountRail(script: Script = makeScript()) {
  return mount(ScriptInfoRail, {
    props: { script, draft: makeDraft() },
    global: {
      stubs: {
        'el-switch': { props: ['modelValue'], template: '<button class="fake-switch" />' },
      },
    },
  })
}

describe('ScriptInfoRail 脚本信息行', () => {
  beforeEach(() => {
    push.mockClear()
  })

  it('名称行下方紧跟脚本 ID，并提供复制按钮', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    const wrapper = mountRail()

    const rows = wrapper.findAll('.rail-kv > div')
    const nameRow = rows[0]!
    expect(nameRow.find('dt').text()).toBe('名称')
    expect(nameRow.text()).toContain('K5全流程')
    // 旧 32 位 id 在窄栏里截断显示，完整值放 title 与复制。
    expect(nameRow.text()).toContain('dace279f4982…')
    expect(nameRow.find('code').attributes('title')).toBe('dace279f4982438c83927b21ddecbd89')

    await nameRow.find('.rail-copy').trigger('click')
    expect(writeText).toHaveBeenCalledWith('dace279f4982438c83927b21ddecbd89')
  })

  it('来源行把标签与录制 ID 放在同一个「来源」标题下，录制 ID 可点开', async () => {
    const script = makeScript({ source: 'mirror', origin_recording_id: 'rec_85ea5044ad0a' })
    const wrapper = mountRail(script)

    const sourceRow = wrapper
      .findAll('.rail-kv > div')
      .find((row) => row.find('dt').text() === '来源')!
    expect(sourceRow.find('.tag').text()).toContain('镜像录制')
    const link = sourceRow.find('.rail-link')
    expect(link.text()).toBe('rec_85ea5044ad0a')

    await link.trigger('click')
    expect(wrapper.emitted('open-origin')?.[0]).toEqual(['rec_85ea5044ad0a'])
  })

  it('没有来源录制时不渲染录制链接', () => {
    const wrapper = mountRail()
    expect(wrapper.find('.rail-link').exists()).toBe(false)
  })

  it('Schema 与更新时间合并成卡片底注，不再各占一行', () => {
    const wrapper = mountRail()
    const foot = wrapper.find('.rail-foot')
    expect(foot.text()).toContain('v1')
    expect(foot.text()).toContain('更新')

    const labels = wrapper.findAll('.rail-kv dt').map((node) => node.text())
    expect(labels).toEqual(['名称', '来源', '所属项目', '启用', '备注', '节点 / 变量'])
    expect(labels).not.toContain('Schema')
    expect(labels).not.toContain('脚本 ID')
  })
})
