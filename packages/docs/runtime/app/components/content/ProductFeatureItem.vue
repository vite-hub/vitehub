<script setup lang="ts">
import { Icon } from "@vite-hub/ui"
defineProps<{
  title: string
  icon?: string
  to: string
}>()
</script>

<template>
  <NuxtLink :to="to" class="block rounded-lg border border-default p-5 hover:bg-elevated">
    <Icon v-if="icon" :name="icon" class="mb-3 size-5" />
    <!-- Each feature is a heading of the landing page, so readers can jump between them. -->
      <h2>{{ title }}</h2>
      <div class="vh-feature-description">
        <slot />
      </div>
  </NuxtLink>
</template>

<style scoped>
/* The sentence is Markdown, so its paragraph and inline code take the size of the card description. */
.vh-feature-description :deep(p) {
  margin: 0;
  font-size: inherit;
  line-height: inherit;
}

.vh-feature-description :deep(code) {
  display: inline;
  border: 0;
  border-radius: 0;
  background: none;
  padding: 0;
  color: var(--ui-text-toned);
  font-size: inherit;
}
</style>
