<script setup lang="ts">
import type { ExamplePreview } from "~/data/examples";

defineProps<{ name: string; preview: ExamplePreview }>();
</script>

<template>
  <figure class="min-w-0 max-w-lg">
    <img
      v-if="preview.kind === 'screenshot'"
      :src="preview.src"
      :alt="preview.alt"
      :width="preview.width"
      :height="preview.height"
      loading="lazy"
      class="h-auto w-full rounded-md border border-default"
    >
    <div
      v-else
      role="img"
      :aria-label="preview.alt"
      class="rounded-md border border-default text-xs text-muted"
    >
      <div aria-hidden="true">
        <div class="flex items-center justify-between gap-2 border-b border-default bg-muted px-4 py-3">
          <span class="font-semibold text-highlighted">{{ preview.app === "drop" ? "Drop" : "Calories" }}</span>
          <span>{{ preview.app === "drop" ? "Private review" : "Meal journal" }}</span>
        </div>
        <div v-if="preview.app === 'drop'" class="p-4 leading-5">
          <p class="text-sm font-semibold text-highlighted">Website launch plan</p>
          <p class="mt-2">Check sign-in and <span class="bg-primary/15 text-highlighted">invite the first reviewers.</span></p>
          <div class="mt-4 border-l-2 border-default pl-3">
            <p class="font-medium text-highlighted">Alex</p>
            <p>Can reviewers comment without editing the plan?</p>
          </div>
        </div>
        <div v-else class="space-y-3 p-4 tabular-nums">
          <p class="text-sm font-semibold text-highlighted">Today · 860 kcal · 54 g protein</p>
          <div class="flex flex-wrap justify-between gap-2">
            <span>Yogurt and oats</span>
            <span>320 kcal · 18 g</span>
          </div>
          <div class="flex flex-wrap justify-between gap-2">
            <span>Chicken rice bowl</span>
            <span>540 kcal · 36 g</span>
          </div>
        </div>
      </div>
    </div>
    <figcaption class="mt-2 text-xs text-muted">
      <NuxtLink
        v-if="preview.kind === 'screenshot'"
        :to="preview.source"
        :aria-label="`Image source for ${name}`"
        target="_blank"
        rel="noopener noreferrer"
        class="inline-flex items-center underline underline-offset-2 pointer-coarse:min-h-11"
      >
        Image source
      </NuxtLink>
      <template v-else>Mockup with sample data</template>
    </figcaption>
  </figure>
</template>
