<script setup lang="ts">
import { Icon } from "@vite-hub/ui"
import type { DocsAppPage } from "@vite-hub/docs"

defineProps<{
  pages: DocsAppPage[]
  isActive: (path: string) => boolean
  indent?: "is-nested" | "is-grouped"
  panel?: boolean
}>()

const icons = useDocsIcons()

function isCode(title: string) {
  return /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(title)
}
</script>

<template>
  <NuxtLink
    v-for="page in pages"
    :key="page.path"
    :to="page.path"
    data-focus-inset
    :class="['vh-docs-sidebar-link', indent, { 'is-active': isActive(page.path) }]"
    :aria-current="isActive(page.path) ? 'page' : undefined"
  >
    <Icon v-if="!panel" :name="icons.page(page)" class="size-4 shrink-0" />
    <span
      :class="['min-w-0', { 'vh-docs-sidebar-code': panel && isCode(page.title) }]"
      :title="panel && isCode(page.title) ? page.title : undefined"
    >{{ page.title }}</span>
  </NuxtLink>
</template>

<style scoped>
.vh-docs-sidebar-code {
  overflow: hidden;
  font-family: var(--font-mono);
  font-size: 0.75rem;
  letter-spacing: 0;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
