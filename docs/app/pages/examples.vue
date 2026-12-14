<script setup lang="ts">
import { examples } from "~/data/examples";

useSeoMeta({
  title: "Projects and templates",
  ogTitle: "Projects and templates",
  description: "Explore open source ViteHub projects to read real application code, or start your own app from a published GitHub template.",
});

const catalogs = [
  {
    kind: "project",
    title: "Projects",
    to: "/projects",
    icon: "i-lucide-git-branch",
    description: "Read the source of complete apps.",
  },
  {
    kind: "template",
    title: "Templates",
    to: "/templates",
    icon: "i-lucide-layout-grid",
    description: "Copy a working app to start your own.",
  },
] as const;

const published = examples.filter(example => example.status === "published");

const publishedOf = (kind: "project" | "template") => published.filter(example => example.kind === kind);

const publishedNames = (kind: "project" | "template") => publishedOf(kind)
  .map(example => example.name)
  .join(", ");
</script>

<template>
  <main class="mx-auto w-full max-w-5xl px-4 py-10 sm:px-6 sm:py-14 lg:px-8">
    <h1 class="text-balance text-3xl font-semibold text-highlighted sm:text-4xl">Projects and templates</h1>

    <ul class="mt-8 grid gap-4 sm:grid-cols-2">
      <UPageCard
        v-for="catalog in catalogs"
        :key="catalog.kind"
        as="li"
        :to="catalog.to"
        :icon="catalog.icon"
        :title="catalog.title"
        :description="catalog.description"
      >
        <template #footer>
          <p class="text-xs leading-5 text-dimmed">{{ publishedNames(catalog.kind) }}</p>
        </template>
      </UPageCard>
    </ul>

    <details class="mt-8 rounded-lg border border-default">
      <summary class="min-h-11 cursor-pointer rounded-lg px-4 py-3 text-sm font-medium text-highlighted hover:bg-elevated focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
        Compare examples
      </summary>
      <div class="space-y-6 border-t border-default px-4 py-5">
        <section v-for="catalog in catalogs" :key="catalog.kind">
          <h2 class="text-sm font-semibold text-highlighted">{{ catalog.title }}</h2>
          <dl class="mt-3 space-y-4">
            <div v-for="example in publishedOf(catalog.kind)" :key="example.slug">
              <dt class="text-sm font-medium text-highlighted">{{ example.name }}</dt>
              <dd class="mt-1 text-sm leading-6 text-muted">{{ example.description }}</dd>
            </div>
          </dl>
        </section>
      </div>
    </details>
  </main>
</template>
