<script setup lang="ts">
import { Icon } from "@vite-hub/ui";
import { closing } from "./content";
</script>

<template>
  <section class="bg-default" aria-labelledby="closing-title">
    <div class="mx-auto grid max-w-[78rem] items-start gap-6 px-4 py-16 sm:px-8 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] lg:gap-16 lg:py-20">
      <div class="grid gap-3">
        <h2 id="closing-title" class="max-w-[12em] text-[1.625rem]/[1.15] font-semibold tracking-[-0.02em] text-highlighted text-balance sm:text-[2rem]/[1.15]">
          {{ closing.title }}
        </h2>
        <p class="font-mono text-xs/[1.6] text-muted">
          {{ closing.release }} ·
          <NuxtLink :to="closing.license.to" class="closing-link">{{ closing.license.label }}</NuxtLink> ·
          <NuxtLink :to="closing.matrix.to" class="closing-link">{{ closing.matrix.label }}</NuxtLink>
        </p>
      </div>
      <nav class="closing-links grid sm:grid-cols-2" :aria-label="closing.title">
        <NuxtLink v-for="link in closing.links" :key="link.to" :to="link.to" data-focus-inset class="closing-card group">
          {{ link.label }}
          <Icon name="i-lucide-arrow-right" class="size-3.5 text-muted" aria-hidden="true" />
        </NuxtLink>
      </nav>
    </div>
  </section>
</template>

<style scoped>
.closing-link {
  color: var(--ui-text-highlighted);
  text-decoration: underline;
  text-decoration-color: var(--ui-border-accented);
  text-underline-offset: 3px;
  transition: text-decoration-color 150ms ease;
}

.closing-links {
  border-top: 1px solid var(--ui-border);
  border-left: 1px solid var(--ui-border);
}

.closing-card {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 1rem;
  border-right: 1px solid var(--ui-border);
  border-bottom: 1px solid var(--ui-border);
  color: var(--ui-text-highlighted);
  font-weight: 500;
  transition: background-color 150ms ease;
}

@media (hover: hover) and (pointer: fine) {
  .closing-link:hover {
    text-decoration-color: currentcolor;
  }

  .closing-card:hover {
    background: var(--ui-bg-elevated);
  }
}
</style>
