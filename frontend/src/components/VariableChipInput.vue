<script setup lang="ts">
// 变量输入框（CodeMirror 6）：把 {{name}} 渲染成内联标签（名字 + × 删除），
// 普通文字保持普通文字；底层文档仍是原始字符串，保存/复制/接口格式不变。
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { EditorState, StateEffect, type Extension } from '@codemirror/state'
import {
  Decoration,
  EditorView,
  MatchDecorator,
  ViewPlugin,
  WidgetType,
  drawSelection,
  dropCursor,
  keymap,
  placeholder as cmPlaceholder,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view'
import { useFormItem } from 'element-plus'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { VARIABLE_RE_SOURCE } from '@/lib/scriptVars'

const props = withDefaults(
  defineProps<{
    modelValue: string
    multiline?: boolean
    disabled?: boolean
    placeholder?: string
    /** 多行最小行数（默认 3）。 */
    rows?: number
    /** 可引用变量（name -> value）；不在其中的 {{name}} 标为警告色。 */
    variables?: Record<string, string>
    /** 小/默认/大，对齐 el-input 尺寸。 */
    size?: 'small' | 'default' | 'large'
    ariaLabel?: string
  }>(),
  {
    multiline: false,
    disabled: false,
    placeholder: '',
    rows: 3,
    variables: () => ({}),
    size: 'default',
    ariaLabel: '',
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  focus: []
  blur: []
}>()

const host = ref<HTMLElement | null>(null)
const focused = ref(false)
const { formItem } = useFormItem()
const invalid = computed(() => formItem?.validateState === 'error')
let view: EditorView | null = null
let applyingExternal = false
let known: Record<string, string> = { ...props.variables }
let lastSelection = { from: 0, to: 0 }

const refreshVariables = StateEffect.define<null>()

function chipTitle(name: string, missing: boolean): string {
  if (missing) return `未在可引用变量中找到 ${name}；运行时可能保持原样`
  const value = known[name] ?? ''
  return value ? `${name} = ${value}` : `${name} = （空）`
}

function sameVariables(
  left: Record<string, string>,
  right: Record<string, string>,
): boolean {
  const leftKeys = Object.keys(left)
  if (leftKeys.length !== Object.keys(right).length) return false
  return leftKeys.every((key) => key in right && left[key] === right[key])
}

class VarChipWidget extends WidgetType {
  constructor(
    readonly name: string,
    readonly raw: string,
    readonly title: string,
    readonly missing: boolean,
  ) {
    super()
  }

  eq(other: WidgetType): boolean {
    return (
      other instanceof VarChipWidget &&
      other.name === this.name &&
      other.raw === this.raw &&
      other.title === this.title &&
      other.missing === this.missing
    )
  }

  toDOM(editor: EditorView): HTMLElement {
    const wrap = document.createElement('span')
    wrap.className = `var-chip${this.missing ? ' is-missing' : ''}`
    wrap.title = this.title
    wrap.dataset.var = this.name

    const label = document.createElement('span')
    label.className = 'var-chip-name'
    label.textContent = this.name

    const remove = document.createElement('button')
    remove.type = 'button'
    remove.className = 'var-chip-remove'
    remove.title = `删除引用 ${this.raw}（也可用退格键）`
    remove.setAttribute('aria-label', `删除变量引用 ${this.name}`)
    remove.tabIndex = -1
    remove.textContent = '×'
    remove.addEventListener('mousedown', (event) => {
      event.preventDefault()
      event.stopPropagation()
    })
    remove.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      removeToken(editor, wrap, this.raw)
    })

    wrap.append(label, remove)
    return wrap
  }

  ignoreEvent(event: Event): boolean {
    return event.type !== 'click' && event.type !== 'mousedown'
  }
}

function removeToken(editor: EditorView, dom: HTMLElement, raw: string): void {
  const doc = editor.state.doc.toString()
  let pos = 0
  try {
    pos = editor.posAtDOM(dom)
  } catch {
    pos = 0
  }
  // 位置相近的同类 token 可能重复（例如两个 {{A}}），取离标签最近的一个。
  let best = -1
  let bestDistance = Number.POSITIVE_INFINITY
  let index = doc.indexOf(raw)
  while (index >= 0) {
    const distance = Math.abs(index - pos)
    if (distance < bestDistance) {
      best = index
      bestDistance = distance
    }
    index = doc.indexOf(raw, index + 1)
  }
  if (best < 0) return
  editor.dispatch({ changes: { from: best, to: best + raw.length } })
  editor.focus()
}

const matcher = new MatchDecorator({
  regexp: new RegExp(VARIABLE_RE_SOURCE, 'g'),
  decoration: (match) => {
    const name = match[1] ?? ''
    const missing = !(name in known)
    return Decoration.replace({
      widget: new VarChipWidget(name, match[0], chipTitle(name, missing), missing),
      inclusive: false,
    })
  },
})

const variablePlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet

    constructor(editor: EditorView) {
      this.decorations = matcher.createDeco(editor)
    }

    update(update: ViewUpdate): void {
      const refreshed = update.transactions.some((tr) =>
        tr.effects.some((effect) => effect.is(refreshVariables)),
      )
      if (update.docChanged || update.viewportChanged || refreshed) {
        this.decorations = matcher.createDeco(update.view)
      } else {
        this.decorations = matcher.updateDeco(update, this.decorations)
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
)

const atomicRanges = EditorView.atomicRanges.of(
  (editor) => editor.plugin(variablePlugin)?.decorations ?? Decoration.none,
)

const theme = EditorView.theme({
  '&': {
    backgroundColor: 'transparent',
    color: 'var(--ink)',
    fontSize: '12px',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': {
    fontFamily: 'inherit',
    lineHeight: '1.55',
  },
  '.cm-content': {
    padding: '0',
    minHeight: '18px',
    caretColor: 'var(--accent)',
  },
  '.cm-line': { padding: '0' },
  '.cm-placeholder': { color: 'var(--muted-2)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--accent)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': {
    backgroundColor: 'var(--accent-soft)',
  },
})

const wrapperClass = computed(() => [
  'variable-chip-input',
  `is-${props.size}`,
  {
    'is-multiline': props.multiline,
    'is-disabled': props.disabled,
    'is-focused': focused.value,
    'is-error': invalid.value,
  },
])

const wrapperStyle = computed(() => {
  if (props.multiline) {
    const rows = Math.max(1, Number(props.rows) || 3)
    return { minHeight: `${rows * 19 + 14}px` }
  }
  return { height: props.size === 'small' ? '28px' : props.size === 'large' ? '38px' : '32px' }
})

function extensions(): Extension[] {
  const list: Extension[] = [
    history(),
    drawSelection(),
    dropCursor(),
    cmPlaceholder(props.placeholder),
    theme,
    variablePlugin,
    atomicRanges,
    EditorView.contentAttributes.of({
      'aria-label': props.ariaLabel || props.placeholder || '变量输入',
      role: 'textbox',
      spellcheck: 'false',
    }),
    EditorView.editable.of(!props.disabled),
    keymap.of([
      ...(props.multiline ? [] : [{ key: 'Enter', run: () => true }]),
      ...defaultKeymap,
      ...historyKeymap,
    ]),
    EditorView.updateListener.of((update) => {
      if (update.selectionSet) {
        const main = update.state.selection.main
        lastSelection = { from: main.from, to: main.to }
      }
      if (!update.docChanged || applyingExternal) return
      emit('update:modelValue', update.state.doc.toString())
    }),
    EditorView.domEventHandlers({
      paste: (event, editor) => {
        if (props.multiline) return false
        const text = event.clipboardData?.getData('text/plain') ?? ''
        if (!text.includes('\n') && !text.includes('\r')) return false
        event.preventDefault()
        editor.dispatch(editor.state.replaceSelection(text.replace(/\r?\n/g, ' ')))
        return true
      },
    }),
  ]
  if (props.multiline) list.push(EditorView.lineWrapping)
  return list
}

function createView(): void {
  if (!host.value) return
  known = { ...props.variables }
  view = new EditorView({
    parent: host.value,
    state: EditorState.create({
      doc: props.modelValue,
      extensions: extensions(),
    }),
  })
  lastSelection = { from: view.state.doc.length, to: view.state.doc.length }
  view.contentDOM.addEventListener('focus', onFocus)
  view.contentDOM.addEventListener('blur', onBlur)
  observer?.observe(host.value)
}

function destroyView(): void {
  if (!view) return
  observer?.disconnect()
  view.contentDOM.removeEventListener('focus', onFocus)
  view.contentDOM.removeEventListener('blur', onBlur)
  view.destroy()
  view = null
}

function rebuild(): void {
  destroyView()
  void nextTick(createView)
}

function onFocus(): void {
  focused.value = true
  emit('focus')
}

function onBlur(): void {
  focused.value = false
  emit('blur')
}

let observer: ResizeObserver | null = null

onMounted(() => {
  observer = new ResizeObserver(() => view?.requestMeasure())
  createView()
})

onBeforeUnmount(() => {
  destroyView()
  observer = null
})

watch(
  () => props.modelValue,
  (value) => {
    if (!view || applyingExternal || view.composing) return
    const current = view.state.doc.toString()
    if (current === value) return
    applyingExternal = true
    view.dispatch({ changes: { from: 0, to: current.length, insert: value } })
    applyingExternal = false
  },
)

watch(
  () => props.variables,
  (value) => {
    const next = value ?? {}
    if (sameVariables(known, next)) return
    known = { ...next }
    view?.dispatch({ effects: refreshVariables.of(null) })
  },
  { deep: true },
)

watch(
  () => [props.multiline, props.disabled, props.placeholder, props.ariaLabel] as const,
  () => rebuild(),
)

/** 在最后一次选区处插入 {{name}}，供 VariableField 的变量按钮调用。 */
function insertVariable(name: string): void {
  if (!view || props.disabled) return
  const selection = view.hasFocus ? view.state.selection.main : lastSelection
  const token = `{{${name}}}`
  view.dispatch({
    changes: { from: selection.from, to: selection.to, insert: token },
    selection: { anchor: selection.from + token.length },
    scrollIntoView: true,
  })
  view.focus()
}

defineExpose({ insertVariable })
</script>

<template>
  <div ref="host" :class="wrapperClass" :style="wrapperStyle" />
</template>

<style scoped>
.variable-chip-input {
  position: relative;
  display: flex;
  align-items: center;
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--surface);
  transition:
    border-color 0.15s ease,
    box-shadow 0.15s ease;
}

.variable-chip-input.is-multiline {
  align-items: stretch;
}

.variable-chip-input:hover {
  border-color: var(--line-2);
}

.variable-chip-input.is-focused {
  border-color: var(--accent);
  box-shadow: 0 0 0 1px var(--accent-soft);
}

.variable-chip-input.is-error {
  border-color: var(--red);
}

.variable-chip-input.is-error.is-focused {
  box-shadow: 0 0 0 1px var(--red-soft);
}

.variable-chip-input.is-disabled {
  background: var(--surface-2);
  opacity: 0.75;
}

.variable-chip-input :deep(.cm-editor) {
  width: 100%;
  min-width: 0;
  background: transparent;
}

.variable-chip-input :deep(.cm-scroller) {
  overflow-x: auto;
  overflow-y: hidden;
  padding: 4px 30px 4px 8px;
}

.variable-chip-input.is-small :deep(.cm-scroller) {
  padding-top: 3px;
  padding-bottom: 3px;
}

.variable-chip-input.is-multiline :deep(.cm-scroller) {
  overflow-y: auto;
  padding-top: 6px;
  padding-bottom: 6px;
}

.variable-chip-input :deep(.cm-content) {
  white-space: pre;
}

.variable-chip-input.is-multiline :deep(.cm-content) {
  white-space: pre-wrap;
}

.variable-chip-input :deep(.cm-line) {
  font-family: inherit;
}

/* 内联变量标签：名字 + × 删除按钮；未知变量用警告色。 */
.variable-chip-input :deep(.var-chip) {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  max-width: 220px;
  margin: 0 1px;
  padding: 0 1px 0 5px;
  border-radius: 4px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 11px;
  line-height: 16px;
  vertical-align: middle;
  user-select: none;
}

.variable-chip-input :deep(.var-chip.is-missing) {
  background: var(--amber-soft);
  color: var(--amber);
}

.variable-chip-input :deep(.var-chip-name) {
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.variable-chip-input :deep(.var-chip-remove) {
  flex: none;
  padding: 0 3px;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: inherit;
  font-size: 12px;
  line-height: 14px;
  cursor: pointer;
  opacity: 0.55;
}

.variable-chip-input :deep(.var-chip-remove:hover) {
  background: var(--red-soft);
  color: var(--red);
  opacity: 1;
}

.variable-chip-input.is-disabled :deep(.var-chip-remove) {
  display: none;
}

.variable-chip-input :deep(.cm-placeholder) {
  font-size: 12px;
}
</style>
