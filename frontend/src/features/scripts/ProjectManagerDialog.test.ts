import { flushPromises, mount } from '@vue/test-utils'
import { ElMessageBox } from 'element-plus'
import { describe, expect, it, vi } from 'vitest'

import type { Project } from '@/types/api'

import ProjectManagerDialog from './ProjectManagerDialog.vue'

const updateMutation = vi.hoisted(() => ({ mutateAsync: vi.fn(async () => ({ id: 'p1' })) }))

vi.mock('@/api/projects', () => ({
  useCreateProject: () => ({ mutateAsync: vi.fn(), isPending: { value: false } }),
  useUpdateProject: () => updateMutation,
  useDeleteProject: () => ({ mutateAsync: vi.fn(), isPending: { value: false } }),
}))

const dialogStub = {
  props: ['modelValue', 'title', 'width'],
  emits: ['update:modelValue'],
  template: '<div class="dialog-stub"><slot /><slot name="footer" /></div>',
}

const project: Project = {
  id: 'p1',
  name: 'K5',
  color: '',
  notes: '',
  created_at: null,
  updated_at: null,
}

function mountDialog() {
  return mount(ProjectManagerDialog, {
    props: {
      open: true,
      projects: [project],
      counts: new Map<string | null, number>([['p1', 2]]),
    },
    global: {
      stubs: {
        'el-dialog': dialogStub,
        'el-button': true,
        'el-select': true,
        'el-option': true,
      },
    },
  })
}

describe('ProjectManagerDialog', () => {
  it('renders rename / delete as icon buttons with accessible labels', () => {
    const wrapper = mountDialog()

    const renameButton = wrapper.find('button[aria-label="重命名"]')
    expect(renameButton.exists()).toBe(true)
    expect(renameButton.text()).toBe('')
    expect(renameButton.html()).toContain('#i-edit')

    const deleteButton = wrapper.find('button[aria-label="删除项目"]')
    expect(deleteButton.exists()).toBe(true)
    expect(deleteButton.text()).toBe('')
    expect(deleteButton.html()).toContain('#i-trash')
    expect(deleteButton.classes()).toContain('danger')
  })

  it('keeps the rename flow behind the icon button', async () => {
    const prompt = vi.spyOn(ElMessageBox, 'prompt').mockResolvedValue({ value: 'K6' } as never)
    const wrapper = mountDialog()

    await wrapper.find('button[aria-label="重命名"]').trigger('click')
    await flushPromises()

    expect(prompt).toHaveBeenCalled()
    expect(updateMutation.mutateAsync).toHaveBeenCalledWith({ id: 'p1', name: 'K6' })
    prompt.mockRestore()
  })
})
