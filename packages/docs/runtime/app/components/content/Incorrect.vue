<script setup lang="ts">
import Example from "./Example.vue"

defineOptions({ inheritAttrs: false })
defineProps<{ title?: string }>()
</script>

<template>
  <Example v-bind="$attrs">
    <template #title>
      <UIcon name="i-lucide-circle-x" class="size-4" :style="{ color: 'var(--ui-error)' }" aria-hidden="true" />
      <slot name="title">{{ title ?? "Incorrect" }}</slot>
    </template>
    <slot />
  </Example>
</template>
