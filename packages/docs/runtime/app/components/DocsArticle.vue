<script setup lang="ts">
import DocsCodePre from "./DocsCodePre.vue"

import type { DocsPageResponse } from "@vite-hub/docs"

const props = defineProps<{
  response: DocsPageResponse
}>()

const page = computed(() => props.response.page)
const tutorial = computed(() => page.value.layout === "tutorial")
const tocLinks = computed(() => page.value.toc ? props.response.document.toc : [])
const section = useDocsSection()
const hasCodePanel = computed(() => tutorial.value && page.value.codePanel === true)
const body = useTemplateRef<HTMLElement>("body")
const pageUi = computed(() => ({
  root: hasCodePanel.value
    ? "!grid !grid-cols-1 !gap-0 lg:!grid-cols-1 lg:!gap-0 xl:!grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] xl:!gap-8"
    : tocLinks.value.length
    ? "!grid !grid-cols-1 !gap-0 lg:!grid-cols-1 lg:!gap-0 xl:!grid-cols-[minmax(0,1fr)_var(--vh-toc-width)] xl:!gap-10"
    : "!grid !grid-cols-1 !gap-0 lg:!grid-cols-1 lg:!gap-0",
  center: "min-w-0 lg:!col-span-1",
  right: hasCodePanel.value ? "hidden xl:block xl:!col-span-1 xl:!w-full" : "hidden xl:block xl:!col-span-1 xl:!w-[calc(100%+0.5rem)]",
}))
</script>

<template>
  <article class="vh-docs-article" :class="{ 'has-code-panel': hasCodePanel }" :data-path="page.path">
    <div :class="pageUi.root">
      <div :class="pageUi.center">
        <DocsPageHeading :headline="page.eyebrow" :title="page.sourceTitle" :description="page.tagline" class="pt-6 sm:pt-10">
          <DocsPageHeaderLinks />
        </DocsPageHeading>
        <details v-if="tocLinks.length" class="vh-mobile-outline border-b border-default py-2 xl:hidden">
          <summary class="cursor-pointer py-1 text-sm font-medium text-muted pointer-coarse:min-h-11">On this page</summary>
          <DocsOutline :links="tocLinks" />
        </details>

        <div
          ref="body"
          class="docs-content vh-article-body mt-8 max-xl:mt-5 !px-0 !pb-16"
          :class="{ 'docs-tutorial-content': tutorial }"
        >
          <!-- Code is comark-ui's code block, except beside a code panel, which reads the file name bar of DocsCodePre. -->
          <DocsMarkdown :document="response.document" :components="hasCodePanel ? { pre: DocsCodePre } : undefined" />
          <DocsPageCredits v-if="response.credits" :credits="response.credits" class="not-prose mt-10" />
        </div>

        <!-- Every page ends with the full product list, in the content column. -->
        <!-- Below the content: its links work before it hydrates. -->
        <LazyDocsCatalogFooter hydrate-on-visible :current="section" class="vh-article-explore" />
      </div>
      <div v-if="hasCodePanel || tocLinks.length" :class="pageUi.right">
        <DocsCodePanel v-if="hasCodePanel" :body="body" />
        <aside v-else class="vh-article-outline" aria-label="Page outline">
          <p class="mb-2 text-sm font-medium text-highlighted">On this page</p>
          <DocsOutline :links="tocLinks" />
        </aside>
      </div>
    </div>
  </article>
</template>

<style scoped>
.vh-docs-article {
  width: 100%;
  max-width: calc(var(--vh-content-width) + var(--vh-toc-width) + 6rem);
  margin-inline: auto;
  padding-inline: 1rem;
}

/* Below 40rem this is the only gutter. Wider pages add the page padding around it. */
@media (min-width: 40rem) {
  .vh-docs-article {
    padding-inline: 1.25rem;
  }
}

.vh-article-body {
  min-width: 0;
}

/* Beside the code panel the article spans the page column, and the panel reaches the right edge. */
@media (min-width: 80rem) {
  .vh-docs-article.has-code-panel {
    max-width: none;
    padding-right: 0;
    padding-left: 1.5rem;
  }
}

/* The page body already ends with padding, so the list drops its own top margin. */
.vh-docs-article .vh-article-explore {
  margin-top: 0;
  margin-bottom: 4rem;
}

.vh-article-body :deep(h1:first-child) {
  display: none;
}

.docs-tutorial-content {
  counter-reset: tutorial-step;
}

.vh-article-outline {
  position: sticky;
  align-self: start;
  top: calc(var(--ui-header-height) + 2rem);
  max-height: calc(100dvh - var(--ui-header-height) - 4rem);
  overflow-y: auto;
  margin-inline: -0.25rem;
  padding: 2.5rem 0.25rem;
}

@media (min-width: 40rem) {
  .vh-docs-article {
    padding-inline: 2rem;
  }
}
</style>
