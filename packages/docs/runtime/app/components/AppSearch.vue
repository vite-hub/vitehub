<script setup lang="ts">
import { defineShortcuts } from "#imports"
import { docsSectionForPath, docsSectionHome } from "#docs/navigation"

import { loadDocsSearch, type DocsSearch } from "../utils/docs-search"

const { appBase } = useDocsConfig()
const manifest = useDocsManifest()
const icons = useDocsIcons()
const links = computed(() => manifest.sections.map(section => ({
  label: section.title,
  to: docsSectionHome(section),
  icon: icons.section(section),
})))
const results = shallowRef<ReturnType<DocsSearch>>([])
const navigation = computed(() => results.value.map(({ id }) => {
  const path = id.split("#")[0]!
  const section = docsSectionForPath(manifest, path)
  const page = section?.pages.find(page => page.path === path)
  const icon = section?.path === path ? icons.section(section) : page && icons.page(page)
  return { path, title: section?.title ?? "", icon }
}))

const status = ref<"idle" | "loading" | "ready" | "error">("idle")
let rank: DocsSearch | undefined
const { open } = useContentSearch()
const hasOpened = ref(open.value)
const inputId = useId()

async function load() {
  if (status.value === "loading" || status.value === "ready") return
  status.value = "loading"
  rank = await loadDocsSearch(appBase)
  status.value = rank ? "ready" : "error"
}

function retry() {
  document.getElementById(inputId)?.focus()
  void load()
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
      open.value = !open.value
    },
  },
})

async function search(query: string, options?: { limit?: number }) {
  results.value = rank?.(query, options?.limit ?? 30) ?? []
  return results.value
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
    :input="{ id: inputId }"
    :links="searchTerm ? [] : links"
    :navigation="navigation"
    :search="search"
    :search-status="status"
    :search-delay="0"
    :fuse="{ resultLimit: 30 }"
    :ui="{ empty: status === 'error' ? 'hidden' : '' }"
  >
    <template #item-label="{ item }">
      <span v-if="item.prefix" class="vh-search-path">{{ searchPath(item.prefix) }}</span>
      <span class="vh-search-title">{{ item.label }}</span>
    </template>

    <template #empty="{ searchTerm: term }">
      <span v-if="status === 'loading'" role="status">Loading search…</span>
      <span v-else-if="status === 'ready'">No pages match “{{ term }}”.</span>
    </template>

    <template v-if="status === 'error'" #footer>
      <div class="flex items-center justify-between gap-3 px-4 py-2 text-sm">
        <span role="alert">Search could not load.</span>
        <button type="button" class="cursor-pointer rounded px-2 py-1 font-medium text-highlighted underline" @click="retry">Try again</button>
      </div>
    </template>
  </LazyUContentSearch>
</template>
