<script setup lang="ts">
// 一行式「备注 / 说明」字段：默认只读展示文字，悬停（或键盘聚焦）时右侧出现编辑按钮。
// 空值显示占位（默认「暂无～」）；编辑态 Enter 提交、Shift+Enter 换行、Esc 还原、失焦提交。
import { computed, nextTick, ref } from 'vue'

import SignalIcon from '@/components/SignalIcon.vue'

const props = withDefaults(
  defineProps<{
    modelValue: string
    placeholder?: string
    ariaLabel?: string
    disabled?: boolean
    /** 编辑态最多显示几行（超出滚动）。 */
    editRows?: number
  }>(),
  { placeholder: '暂无～', ariaLabel: '备注', disabled: false, editRows: 3 },
)

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const editing = ref(false)
const draft = ref('')
const textareaRef = ref<HTMLTextAreaElement | null>(null)

const text = computed(() => String(props.modelValue ?? ''))
const isEmpty = computed(() => text.value.trim().length === 0)

function startEdit(): void {
  if (props.disabled) return
  draft.value = text.value
  editing.value = true
  void nextTick(() => {
    const el = textareaRef.value
    if (!el) return
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  })
}

function commit(): void {
  if (!editing.value) return
  editing.value = false
  const next = draft.value.trim()
  if (next !== text.value.trim()) emit('update:modelValue', next)
}

function cancel(): void {
  if (!editing.value) return
  editing.value = false
  draft.value = ''
}
</script>

<template>
  <div :class="['inline-note', { 'is-editing': editing, 'is-empty': isEmpty && !editing }]">
    <textarea
      v-if="editing"
      ref="textareaRef"
      v-model="draft"
      class="note-input"
      :rows="editRows"
      :aria-label="ariaLabel"
      placeholder="写点备注…"
      @keydown.enter.exact.prevent="commit"
      @keydown.esc.prevent="cancel"
      @blur="commit"
    />
    <template v-else>
      <span class="note-text" :title="text">{{ isEmpty ? placeholder : text }}</span>
      <span class="note-actions">
        <button
          type="button"
          class="icon-btn note-edit"
          :disabled="disabled"
          :aria-label="`编辑${ariaLabel}`"
          :title="`编辑${ariaLabel}`"
          @click="startEdit"
        >
          <SignalIcon name="edit" :size="12" />
        </button>
      </span>
    </template>
  </div>
</template>

<style scoped>
.inline-note {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  width: 100%;
  min-width: 0;
}

.note-text {
  display: -webkit-box;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--ink-2);
  font-size: 11.5px;
  line-height: 1.5;
  overflow-wrap: anywhere;
  text-overflow: ellipsis;
  white-space: pre-wrap;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
}

.inline-note.is-empty .note-text {
  color: var(--muted-2);
}

.note-actions {
  display: flex;
  flex: none;
  align-items: center;
  height: 20px;
}

.note-edit {
  width: 22px;
  height: 22px;
  opacity: 0;
  transition: opacity 120ms var(--ease-out);
}

.inline-note:hover .note-edit,
.inline-note:focus-within .note-edit {
  opacity: 0.8;
}

.note-edit:focus-visible {
  opacity: 1;
}

.note-input {
  width: 100%;
  min-height: 52px;
  padding: 5px 8px;
  border: 1px solid var(--accent);
  border-radius: 6px;
  background: var(--surface);
  color: var(--ink);
  font-family: inherit;
  font-size: 11.5px;
  line-height: 1.5;
  outline: none;
  resize: vertical;
}

.note-input::placeholder {
  color: var(--muted-2);
}
</style>
