<script setup lang="ts">
import type { DocsTocLink } from "@vite-hub/docs"

defineProps<{ links: DocsTocLink[] }>()
</script>

<template>
  <ul>
    <li v-for="link in links" :key="link.id">
      <a :href="`#${link.id}`" class="block py-1 text-[0.8125rem] leading-5 wrap-anywhere text-muted hover:text-highlighted">{{ link.text }}</a>
      <DocsOutline v-if="link.children?.length" :links="link.children" class="ps-3" />
    </li>
  </ul>
</template>
