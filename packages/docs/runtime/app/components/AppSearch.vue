<script setup lang="ts">
import { defineShortcuts } from "#imports"
import { docsSectionHome } from "#docs/navigation"

import { loadDocsSearch, type DocsSearch } from "../utils/docs-search"

const { appBase } = useDocsConfig()
const manifest = useDocsManifest()
const icons = useDocsIcons()
const navigation = computed(() => manifest.sections.map(section => ({
  title: section.title,
  path: section.path,
  icon: icons.section(section),
  children: section.pages.filter(page => page.navigation).map(page => ({ title: page.title, path: page.path, icon: icons.page(page) })),
})))
const links = computed(() => navigation.value.map((item, index) => ({ label: item.title, icon: item.icon, to: docsSectionHome(manifest.sections[index]!) })))

const status = ref<"idle" | "loading" | "ready" | "error">("idle")
let rank: DocsSearch | undefined
const { open } = useContentSearch()
const hasOpened = ref(open.value)

async function load() {
  if (status.value === "loading" || status.value === "ready") return
  status.value = "loading"
  try {
    rank = await loadDocsSearch(appBase)
    status.value = "ready"
  }
  catch {
    status.value = "error"
  }
}

watch(open, (value) => {
  if (!value) return
  hasOpened.value = true
  void load()
}, { immediate: true })

defineShortcuts({
  meta_k: {
    usingInput: true,
    handler: () => {
      hasOpened.value = true
      open.value = !open.value
    },
  },
})

async function search(query: string, options?: { limit?: number }) {
  return rank?.(query, options?.limit ?? 30) ?? []
}

const searchTerm = ref("")

function searchPath(prefix: string) {
  return prefix.replace(/\s*>$/, "").split(" > ").join(" / ")
}
</script>

<template>
  <LazyUContentSearch
    v-if="hasOpened"
    v-model:search-term="searchTerm"
    shortcut=""
    :links="searchTerm ? [] : links"
    :navigation="navigation"
    :search="search"
    :search-status="status"
    :search-delay="0"
    :fuse="{ resultLimit: 30 }"
  >
    <template #item-label="{ item }">
      <span v-if="item.prefix" class="vh-search-path">{{ searchPath(item.prefix) }}</span>
      <span class="vh-search-title">{{ item.label }}</span>
    </template>

    <template #empty="{ searchTerm: term }">
      <span v-if="status === 'error'">Search could not load. Reload the page to try again.</span>
      <span v-else-if="status !== 'ready'">Loading the search index…</span>
      <span v-else>No pages match “{{ term }}”.</span>
    </template>
  </LazyUContentSearch>
</template>
