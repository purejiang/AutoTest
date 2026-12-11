<script setup lang="ts">
// 失败截图开关（节点 / 脚本共用）：主开关关闭时节点开关置灰并说明不生效。
import { computed } from 'vue'

import ParamField from '@/components/ParamField.vue'

const props = withDefaults(
  defineProps<{
    value: boolean
    /** 脚本主开关关闭：节点开关不生效。 */
    blocked?: boolean
    label?: string
    hintOn?: string
    hintOff?: string
    blockedHint?: string
    /** 额外一行固定说明（脚本侧「节点里单独开启才生效」）。 */
    hint?: string
    testId?: string
  }>(),
  {
    blocked: false,
    label: '失败时截图',
    hintOn: '失败时保存截图',
    hintOff: '该节点不截图',
    blockedHint: '脚本已关闭失败截图，此开关不生效。',
    hint: '',
    testId: '',
  },
)

const emit = defineEmits<{ 'update:value': [value: boolean] }>()

const stateText = computed(() => {
  if (props.blocked) return props.blockedHint
  return props.value ? props.hintOn : props.hintOff
})
</script>

<template>
  <ParamField :label="label" :hint="hint" full>
    <div class="row wrap screenshot-row">
      <el-switch
        :data-test="testId"
        :model-value="value"
        :disabled="blocked"
        size="small"
        aria-label="失败时是否截图"
        @update:model-value="emit('update:value', Boolean($event))"
      />
      <span class="hint">{{ stateText }}</span>
    </div>
  </ParamField>
</template>

<style scoped>
.screenshot-row {
  align-items: center;
}
</style>
