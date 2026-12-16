<script setup lang="ts">
import { Button, Icon, Empty } from "@vite-hub/ui";
import { learnFacts } from "#build/learn-facts.mjs";
import { buildLearnCatalog, filterQuickstarts, learnMeta } from "~/utils/learn-catalog";

import type { DocsPageResponse } from "@vite-hub/docs";

definePageMeta({ layout: "docs" });

const title = "Learn ViteHub";
const description = "Build your first ViteHub app in the browser, then add one primitive at a time to your own app.";
useSeoMeta({ title, ogTitle: title, description, ogDescription: description });

const manifest = useDocsManifest();
const workspacePages = manifest.pages
  .filter(page => page.layout === "learn" || page.path === "/playground")
  .sort((a, b) => a.order - b.order);
const { data: workspaces } = await useAsyncData("learn:workspaces", async () => {
  const pages = await Promise.all(workspacePages.map(async ({ path }) => {
    const { page } = await $fetch<DocsPageResponse>(`/api/_docs/page${path}.json`);
    return page;
  }));
  return {
    lessons: pages.flatMap(page => page.layout === "learn" ? [{ path: page.path, lesson: page.workspace?.lesson ?? page.path }] : []),
    examples: pages.find(page => page.layout === "playground")?.workspace?.examples ?? [],
  };
});
const examples = workspaces.value?.examples ?? [];
const catalog = buildLearnCatalog({ sections: manifest.sections, runnable: workspaces.value?.lessons ?? [], facts: learnFacts });

const search = ref("");
const searchInput = useTemplateRef("searchInput");
const quickstarts = computed(() => filterQuickstarts(catalog.quickstarts, search.value));
const quickstartCount = computed(() => quickstarts.value.reduce((count, group) => count + group.entries.length, 0));

function clearSearch() {
  search.value = "";
  searchInput.value?.focus();
}
</script>

<template>
  <div class="mx-auto w-full max-w-4xl space-y-10 px-4 py-8 wrap-anywhere sm:px-6 sm:py-12 lg:px-8">
    <h1 id="learn-title" class="text-3xl font-semibold tracking-tight text-highlighted sm:text-4xl">{{ title }}</h1>

    <section v-if="catalog.browser.length" aria-labelledby="learn-browser">
      <h2 id="learn-browser" class="text-xl font-semibold text-highlighted">Start in your browser</h2>
      <p class="mt-1 text-pretty text-sm leading-6 text-muted">
        Use Chrome, Edge, or Firefox on a desktop. No setup required.
      </p>
      <ol class="mt-3 list-decimal divide-y divide-default pl-5 marker:text-muted">
        <li v-for="entry in catalog.browser" :key="entry.to">
          <NuxtLink :to="entry.to" external class="group flex flex-col gap-1 rounded-md px-2 py-3 hover:bg-elevated sm:flex-row sm:items-baseline sm:justify-between sm:gap-6">
            <span class="min-w-0">
              <span class="font-medium text-highlighted underline decoration-default underline-offset-4 group-hover:decoration-current">{{ entry.title }}</span>
              <span class="mt-1 block max-w-prose text-pretty text-sm leading-6 text-muted">{{ entry.description }}</span>
            </span>
            <span class="shrink-0 text-sm text-muted tabular-nums">{{ learnMeta(entry) }}</span>
          </NuxtLink>
        </li>
      </ol>
    </section>

    <section v-if="catalog.projects.length" aria-labelledby="learn-projects">
      <h2 id="learn-projects" class="text-xl font-semibold text-highlighted">Build an app locally</h2>
      <ul class="mt-3 divide-y divide-default">
        <li v-for="entry in catalog.projects" :key="entry.to">
          <NuxtLink :to="entry.to" class="group -mx-2 block rounded-md px-2 py-3 hover:bg-elevated">
            <span class="font-medium text-highlighted underline decoration-default underline-offset-4 group-hover:decoration-current">{{ entry.title }}</span>
            <span class="mt-1 block max-w-prose text-pretty text-sm leading-6 text-muted">{{ entry.description }}</span>
            <span class="mt-1 block text-sm text-muted tabular-nums">{{ entry.product }} · {{ learnMeta(entry) }}</span>
          </NuxtLink>
        </li>
      </ul>
    </section>

    <section v-if="examples.length" aria-labelledby="learn-playground">
      <h2 id="learn-playground" class="text-xl font-semibold text-highlighted">Playground examples</h2>
      <ul class="mt-3 grid gap-x-8 sm:grid-cols-2">
        <li v-for="example in examples" :key="example.id">
          <NuxtLink
            :to="`/playground?example=${encodeURIComponent(example.id)}`"
            external
            class="group -mx-2 grid min-h-11 grid-cols-[5rem_1fr] items-baseline gap-3 rounded-md px-2 py-2.5 text-sm hover:bg-elevated"
          >
            <span class="font-medium text-highlighted underline decoration-default underline-offset-4 group-hover:decoration-current">{{ example.label }}</span>
            <span class="text-muted">{{ example.description }}</span>
          </NuxtLink>
        </li>
      </ul>
    </section>

    <section aria-labelledby="learn-quickstarts">
      <header class="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <h2 id="learn-quickstarts" class="text-xl font-semibold text-highlighted">Quickstarts</h2>
        <input data-slot="input" type="search" ref="searchInput" v-model="search" placeholder="Search quickstarts" aria-label="Search quickstarts" class="w-full sm:w-64" />
      </header>
      <p class="sr-only" role="status">{{ quickstartCount }} quickstarts match.</p>

      <div v-if="quickstarts.length" class="grid gap-x-8 gap-y-6 sm:grid-cols-2">
        <section v-for="group in quickstarts" :key="group.product" :aria-label="group.product" class="border-t border-default pt-4">
          <h3 class="flex items-center gap-2 text-sm font-semibold text-highlighted">
            <Icon v-if="group.icon" :name="group.icon" class="size-4 text-muted" aria-hidden="true" />
            {{ group.product }}
          </h3>
          <ul class="mt-1">
            <li v-for="entry in group.entries" :key="entry.to">
              <NuxtLink :to="entry.to" class="-mx-2 flex min-h-11 items-baseline justify-between gap-3 rounded-md px-2 py-3 text-sm hover:bg-elevated hover:text-highlighted">
                <span>{{ entry.title }}</span>
                <span class="shrink-0 text-muted tabular-nums">{{ entry.minutes }} min</span>
              </NuxtLink>
            </li>
          </ul>
        </section>
      </div>
      <Empty
        v-else
        title="No matching quickstarts"
        description="Try a primitive name, such as Queue or Blob."
      >
        <template #actions><Button variant="outline" @click="clearSearch">Clear search</Button></template>
      </Empty>
    </section>

    <p id="learn-agents" class="border-t border-default pt-6 text-sm leading-6 text-muted">
      <NuxtLink to="/docs/console/mcp" class="text-highlighted underline underline-offset-4">Connect the ViteHub MCP server</NuxtLink>
      to give your coding agent access to the docs.
    </p>
  </div>
</template>
