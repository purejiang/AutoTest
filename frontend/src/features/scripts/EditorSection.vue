<script setup lang="ts">
// 编辑器分区壳：标题（可折叠）+ HelpTip + 计数 + 右侧操作 + 正文。
// 统一节点表单与脚本设置抽屉的分区头部排版；折叠态只保留头部与 actions 摘要。
import SignalIcon from '@/components/SignalIcon.vue'
import HelpTip from '@/components/HelpTip.vue'

const props = withDefaults(
  defineProps<{
    title: string
    /** 标题旁长说明。 */
    help?: string
    /** 右侧计数（如「3 个」「24」）；弱化为等宽元信息。 */
    count?: string | number
    collapsible?: boolean
    /** 仅 collapsible 时生效（受控）。 */
    open?: boolean
    ariaLabel?: string
  }>(),
  { help: '', count: undefined, collapsible: false, open: true, ariaLabel: '' },
)

const emit = defineEmits<{ 'update:open': [open: boolean] }>()

function toggle(): void {
  if (!props.collapsible) return
  emit('update:open', !props.open)
}
</script>

<template>
  <section class="editor-section" :aria-label="ariaLabel || title">
    <div class="editor-section-title">
      <button
        v-if="collapsible"
        type="button"
        class="section-toggle"
        :aria-expanded="open"
        @click="toggle"
      >
        <SignalIcon :name="open ? 'chev-down' : 'chev-right'" :size="12" />
        <span>{{ title }}</span>
      </button>
      <span v-else class="section-title-text">{{ title }}</span>
      <HelpTip v-if="help" :text="help" />
      <span class="spacer" />
      <span v-if="count !== undefined" class="section-count">{{ count }}</span>
      <slot name="actions" />
    </div>
    <div v-show="!collapsible || open" class="editor-section-body">
      <slot />
    </div>
  </section>
</template>

<style scoped>
.section-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  letter-spacing: inherit;
  cursor: pointer;
}

.section-toggle:hover {
  color: var(--ink);
}

.section-count {
  color: var(--muted-2);
  font-family: var(--mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}

.editor-section-body {
  min-width: 0;
}
</style>
