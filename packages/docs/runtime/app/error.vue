<script setup lang="ts">
import { Button, Icon } from "@vite-hub/ui"
import { docsAppPath, docsHomePath, docsSectionHome } from "#docs/navigation"

import { prefetchDocsSearch } from "./utils/docs-search"

import type { NuxtError } from "#app"

const props = defineProps<{
  error: NuxtError
}>()

const config = useDocsConfig()
const manifest = useDocsManifest()
const status = computed(() => props.error.status ?? props.error.statusCode)
const isNotFound = computed(() => status.value === 404)
const canRetry = computed(() => status.value >= 500 || status.value === 408 || status.value === 429)
const title = computed(() => isNotFound.value ? "Page not found" : "This page failed to load")
const description = computed(() => isNotFound.value
  ? "The page may have moved or been renamed. Search the docs, or open one of these sections."
  : "Search for another page or open one of these sections.")

const start = manifest.sections.find(section => section.id === config.start?.section)
const docsHome = docsHomePath(manifest, config.start)
const sections = [
  ...docsHome ? [{ label: "Docs", to: docsHome }] : [],
  ...start ? [{ label: start.title, to: docsSectionHome(start) }] : [],
  ...(config.start?.links ?? []).filter(link => link.to !== config.base),
].filter((link, index, links) => links.findIndex(other => other.to === link.to) === index)

useDocsKitCss()
const openSearch = useDocsSearchOpen()
const reload = () => window.location.reload()
const prefetchSearch = () => prefetchDocsSearch(config.appBase)

useSeoMeta({
  title,
  description,
  robots: "noindex, nofollow",
})
</script>

<template>
  <div class="vh-docs-root ui-sdk">
    <AppHeader />

    <main class="mx-auto flex min-h-[calc(100svh-var(--ui-header-height))] w-full max-w-3xl items-center px-4 py-16 sm:px-6 lg:px-8">
      <section class="w-full border-y border-default py-12 sm:py-16">
        <p class="font-mono text-sm text-muted">
          HTTP {{ status }}
        </p>
        <h1 class="mt-4 max-w-2xl text-balance text-4xl font-semibold tracking-[-0.04em] text-highlighted sm:text-5xl">
          {{ title }}
        </h1>
        <p class="mt-6 max-w-2xl text-pretty text-lg/8 text-muted">
          {{ description }}
        </p>

        <div class="mt-8 flex flex-wrap gap-2">
          <Button variant="solid" v-if="canRetry" label="Reload page" @click="reload">
            <template #icon><Icon name="i-lucide-refresh-cw" /></template>
          </Button>
          <Button
            label="Search the docs"
            variant="outline"
            @click="openSearch = true"
            @pointerenter="prefetchSearch"
            @focus="prefetchSearch"
          >
            <template #icon><Icon name="i-lucide-search" /></template>
          </Button>
        </div>

        <nav class="mt-8 flex flex-wrap gap-x-6 gap-y-3" aria-label="Sections">
          <NuxtLink
            v-for="section in sections"
            :key="section.to"
            class="font-medium text-highlighted underline underline-offset-4"
            :to="section.to"
          >
            {{ section.label }}
          </NuxtLink>
        </nav>

        <p class="mt-10 text-sm text-muted">
          For coding agents:
          <NuxtLink class="underline underline-offset-4 hover:text-highlighted" :to="docsAppPath('/llms.txt', config.appBase)" external>llms.txt</NuxtLink>
          and the
          <NuxtLink class="underline underline-offset-4 hover:text-highlighted" :to="docsAppPath('/sitemap.xml', config.appBase)" external>Sitemap</NuxtLink>.
        </p>
      </section>
    </main>

    <ClientOnly>
      <AppSearch />
    </ClientOnly>
  </div>
</template>
