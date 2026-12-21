<script setup lang="ts">
import { Button, Icon } from "@vite-hub/ui";
import { examples, type Example } from "~/data/examples";

const props = defineProps<{
  kind: Example["kind"];
  title: string;
}>();

const items = computed(() => examples.filter(example => example.kind === props.kind));
const available = computed(() => items.value.filter((example): example is Extract<Example, { status: "published" }> => example.status === "published"));
const upcoming = computed(() => items.value.filter(example => example.status === "pending"));
</script>

<template>
  <div class="@container mx-auto w-full max-w-5xl px-4 py-8 sm:px-6 sm:py-12 lg:px-8">
    <h1 class="text-3xl font-semibold tracking-tight text-highlighted sm:text-4xl">{{ title }}</h1>

    <section class="mt-2 divide-y divide-default" :aria-label="title">
      <article
        v-for="example in available"
        :key="example.slug"
        class="grid items-center gap-5 py-7 @2xl:grid-cols-[minmax(0,1fr)_40%] @2xl:gap-8"
      >
        <div class="min-w-0">
          <h2 class="text-xl font-semibold text-highlighted">
            <NuxtLink
              v-if="example.kind === 'template'"
              :to="`/templates/${example.slug}`"
              :external="example.browser"
              class="underline-offset-4 hover:underline"
            >
              {{ example.name }}
            </NuxtLink>
            <template v-else>{{ example.name }}</template>
          </h2>
          <p class="mt-1 max-w-prose text-pretty text-sm leading-6 text-muted">{{ example.description }}</p>
          <TemplateCommand v-if="example.kind === 'template'" class="mt-4" :template="example">
            <div class="-ml-2.5 flex flex-wrap items-center">
              <Button
                v-if="example.browser"
                :to="`/templates/${example.slug}`"
                external
                class="pointer-coarse:min-h-11"
                label="Open in browser"
                :aria-label="`Open in browser for ${example.name}`"
                variant="ghost"
                size="sm"
              />
              <Button
                :to="example.source"
                target="_blank"
                class="pointer-coarse:min-h-11"
                rel="noopener noreferrer"
                label="View source"
                :aria-label="`View source for ${example.name}`"
                variant="ghost"
                size="sm"
              />
              <Button
                v-if="example.website"
                :to="example.website"
                target="_blank"
                class="pointer-coarse:min-h-11"
                rel="noopener noreferrer"
                label="Open app"
                :aria-label="`Open app for ${example.name}`"
                variant="ghost"
                size="sm"
              />
            </div>
          </TemplateCommand>
          <div v-else class="mt-4 flex flex-wrap items-center gap-2">
            <Button
              :to="example.action.to"
              target="_blank"
              class="pointer-coarse:min-h-11"
              rel="noopener noreferrer"
              :label="example.action.label"
              :aria-label="`${example.action.label} for ${example.name}`"
            />
            <Button
              v-if="example.website"
              :to="example.website"
              target="_blank"
              class="pointer-coarse:min-h-11"
              rel="noopener noreferrer"
              label="Open app"
              :aria-label="`Open app for ${example.name}`"
              variant="ghost"
            >
              <template #trailing><Icon name="i-lucide-arrow-up-right" /></template>
            </Button>
          </div>
          <dl class="mt-4 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs leading-5 text-muted">
            <template v-if="example.kind === 'template'">
              <dt>Start in</dt>
              <dd class="font-mono wrap-anywhere">{{ example.startPath }}</dd>
            </template>
            <dt>Built with</dt>
            <dd>{{ example.builtWith.join(", ") }}</dd>
          </dl>
        </div>
        <ExampleAppPreview :name="example.name" :preview="example.preview" />
      </article>
    </section>

    <details v-if="upcoming.length" class="border-t border-default">
      <summary class="cursor-pointer py-4 text-sm font-medium text-muted hover:text-highlighted">
        In progress ({{ upcoming.length }})
      </summary>
      <dl class="space-y-4 pb-5 text-sm leading-6">
        <div v-for="example in upcoming" :key="example.slug">
          <dt class="font-medium text-highlighted">{{ example.name }}</dt>
          <dd class="max-w-prose text-muted">{{ example.description }} {{ example.publicationNote }}</dd>
        </div>
      </dl>
    </details>

    <p class="border-t border-default pt-5 text-sm leading-6 text-muted">
      <NuxtLink
        to="https://github.com/vite-hub/vitehub/pulls"
        target="_blank"
        rel="noopener noreferrer"
        class="font-medium text-highlighted underline underline-offset-4"
      >
        Open a pull request
      </NuxtLink>
      with your {{ kind }}’s license, source URL, description, ViteHub packages and preview.
    </p>
  </div>
</template>
