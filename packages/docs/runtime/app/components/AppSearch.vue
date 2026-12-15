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
    placeholder="Search docs…"
    :input="{ id: inputId, 'aria-label': 'Search docs', autocomplete: 'off', spellcheck: false }"
    :color-mode="!searchTerm"
    :links="searchTerm ? [] : links"
    :navigation="navigation"
    :search="search"
    :search-status="status"
    :search-delay="0"
    :fuse="{ resultLimit: 30 }"
    :ui="{
      label: searchTerm ? 'sr-only' : '',
      empty: status === 'error' ? 'hidden' : 'py-0',
      content: 'order-last',
      footer: 'p-0',
      item: 'data-highlighted:not-data-disabled:before:bg-elevated',
    }"
  >
    <template #close>
      <UButton variant="ghost" aria-label="Close search" class="size-10 justify-center p-0 pointer-coarse:size-11" @click="open = false">
        <UKbd class="hidden min-w-8 normal-case sm:pointer-fine:inline-flex">Esc</UKbd>
        <UIcon name="i-lucide-x" class="size-5 shrink-0 sm:pointer-fine:hidden" />
      </UButton>
    </template>

    <template #group-label="{ group, label }">
      {{ group.id === 'links' ? 'Browse docs' : label }}
    </template>

    <template #item-label="{ item }">
      <span class="vh-search-title">{{ item.label }}</span>
    </template>

    <template #item-description="{ item }">
      {{ item.prefix ? searchPath(item.prefix) : item.description }}
    </template>

    <template #item-trailing>
      <UIcon name="i-lucide-corner-down-left" class="invisible hidden size-4 text-muted group-data-highlighted:visible sm:pointer-fine:block" />
    </template>

    <template #empty>
      <span v-if="status === 'loading'" role="status" class="block py-4">Loading search…</span>
      <UEmpty
        v-else-if="status === 'ready'"
        role="status"
        variant="naked"
        title="No matching pages"
        description="Try a shorter name or check the spelling."
      />
    </template>

    <template v-if="status === 'error'" #footer>
      <UAlert role="alert" icon="i-lucide-circle-alert" title="Search could not load." orientation="horizontal" class="items-center rounded-none bg-transparent px-4 py-2 ring-0">
        <template #actions>
          <UButton variant="outline" class="min-h-10 px-3 pointer-coarse:min-h-11" @click="retry">Try again</UButton>
        </template>
      </UAlert>
    </template>
  </LazyUContentSearch>
</template>
