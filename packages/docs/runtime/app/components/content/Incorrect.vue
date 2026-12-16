<script setup lang="ts">
import { Icon } from "@vite-hub/ui"
import Example from "./Example.vue"

defineOptions({ inheritAttrs: false })
defineProps<{ title?: string }>()
</script>

<template>
  <Example v-bind="$attrs">
    <template #title>
      <Icon name="i-lucide-circle-x" class="size-4" :style="{ color: 'var(--ui-error)' }" aria-hidden="true" />
      <slot name="title">{{ title ?? "Incorrect" }}</slot>
    </template>
    <slot />
  </Example>
</template>
