<script setup lang="ts">
import { Icon } from "@vite-hub/ui"
import Example from "./Example.vue"

defineOptions({ inheritAttrs: false })
defineProps<{ title?: string }>()
</script>

<template>
  <Example v-bind="$attrs">
    <template #title>
      <Icon name="i-lucide-circle-check" class="size-4" :style="{ color: 'var(--ui-success)' }" aria-hidden="true" />
      <slot name="title">{{ title ?? "Correct" }}</slot>
    </template>
    <slot />
  </Example>
</template>
