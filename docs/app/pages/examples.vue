<script setup lang="ts">
import { Icon } from "@vite-hub/ui";
import { examples } from "~/data/examples";

useSeoMeta({
  title: "Projects and templates",
  ogTitle: "Projects and templates",
  description: "Read the source of a ViteHub app, try a template in your browser or copy it on GitHub.",
});

const published = examples.filter(example => example.status === "published");
const catalogs = [
  { title: "Projects", to: "/projects", entries: published.filter(example => example.kind === "project") },
  { title: "Templates", to: "/templates", entries: published.filter(example => example.kind === "template") },
];
</script>

<template>
  <div class="mx-auto w-full max-w-4xl px-4 py-8 sm:px-6 sm:py-12 lg:px-8">
    <h1 class="text-balance text-3xl font-semibold tracking-tight text-highlighted sm:text-4xl">Projects and templates</h1>
    <p class="mt-2 max-w-prose text-pretty text-sm leading-6 text-muted">
      Read the source of a working ViteHub app. To start your own, try a template in your browser or copy one on GitHub.
    </p>

    <section v-for="catalog in catalogs" :key="catalog.to" class="mt-6">
      <h2 class="text-lg font-semibold">
        <NuxtLink :to="catalog.to" class="inline-flex min-h-11 items-center gap-2 text-highlighted underline-offset-4 hover:underline">
          {{ catalog.title }}
          <Icon name="i-lucide-arrow-right" class="size-4" aria-hidden="true" />
        </NuxtLink>
      </h2>
      <ul class="divide-y divide-default border-t border-default">
        <li
          v-for="example in catalog.entries"
          :key="example.slug"
          class="grid items-baseline gap-x-6 py-4 text-sm sm:grid-cols-[minmax(0,1fr)_auto]"
        >
          <div>
            <h3 class="font-medium text-highlighted">{{ example.name }}</h3>
            <p class="mt-1 max-w-prose text-pretty leading-6 text-muted">{{ example.description }}</p>
          </div>
          <NuxtLink
            :to="example.action.to"
            external
            :target="example.action.kind === 'open' ? undefined : '_blank'"
            rel="noopener noreferrer"
            :aria-label="`${example.action.label} for ${example.name}`"
            class="inline-flex items-center justify-self-start font-medium text-highlighted underline underline-offset-4 max-sm:min-h-11 pointer-coarse:min-h-11"
          >
            {{ example.action.label }}
          </NuxtLink>
        </li>
      </ul>
    </section>
  </div>
</template>
