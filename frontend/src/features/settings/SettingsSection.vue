<script setup lang="ts">
// 设置分区卡：卡内「分区标题 + 一句说明 + 分区操作」+ 一列两列表单行。
// v0.3 原型里没有独立 card-head 条，标题/说明在卡内顶部，行间用 1px 分隔线。
withDefaults(
  defineProps<{
    title: string
    desc?: string
    /** danger：危险操作分区，红边/红标题（配合 impact 文案，不靠颜色单独表意）。 */
    tone?: 'default' | 'danger'
  }>(),
  { desc: '', tone: 'default' },
)
</script>

<template>
  <section
    :class="['card', 'settings-section', `settings-section--${tone}`]"
    :aria-label="title"
  >
    <div class="settings-section-head">
      <div class="settings-section-heading">
        <h2>{{ title }}</h2>
        <p v-if="desc" class="settings-section-desc">{{ desc }}</p>
      </div>
      <div v-if="$slots.actions" class="settings-section-actions">
        <slot name="actions" />
      </div>
    </div>
    <div class="settings-section-body">
      <slot />
    </div>
  </section>
</template>

<style scoped>
.settings-section-head {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 14px 10px;
}

.settings-section-heading {
  flex: 1;
  min-width: 0;
}

.settings-section-heading h2 {
  margin: 0;
  color: var(--ink);
  font-size: 13px;
  font-weight: 650;
  line-height: 1.4;
}

.settings-section-desc {
  margin: 2px 0 0;
  color: var(--muted-2);
  font-size: 11px;
  line-height: 1.5;
}

.settings-section-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}

.settings-section-body {
  padding: 0 14px;
}

.settings-section--danger {
  border-color: var(--red-soft);
}

.settings-section--danger .settings-section-heading h2 {
  color: var(--red);
}

@media (max-width: 640px) {
  .settings-section-head {
    flex-wrap: wrap;
  }

  .settings-section-actions {
    flex: 1 1 100%;
    justify-content: flex-end;
  }
}
</style>