<script setup lang="ts">
import { Button, Empty, Icon } from "@vite-hub/ui"
import { Command, CommandInput, CommandItem, CommandList } from "@ui-sdk/vue/command"
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from "@ui-sdk/vue/dialog"
import { useShortcut } from "@ui-sdk/vue/shortcuts"
import { useOnline } from "@vueuse/core"
import { createDocsPageSearch, docsSectionForPath, docsSectionHome } from "#docs/navigation"
import { loadDocsSearch, type DocsSearch } from "../utils/docs-search"

const { appBase } = useDocsConfig()
const manifest = useDocsManifest()
const icons = useDocsIcons()
const open = useDocsSearchOpen()
const online = useOnline()
const inputId = useId()
const field = useTemplateRef<HTMLElement>("field")
const searchTerm = ref("")
const status = ref<"idle" | "loading" | "ready" | "error">("idle")
const rank = shallowRef<DocsSearch>()
const pages = computed(() => createDocsPageSearch(manifest))
const query = computed(() => searchTerm.value.trim())
const results = computed(() => {
  if (!query.value) return manifest.sections.map(section => ({
    id: docsSectionHome(section), title: section.title, icon: icons.section(section), trail: "",
  }))
  return (rank.value ?? pages.value)(query.value, 30).map(({ id, title, titles }) => {
    const path = id.split("#")[0]!
    const section = docsSectionForPath(manifest, path)
    const page = section?.pages.find(page => page.path === path)
    const icon = section?.path === path ? icons.section(section) : page && icons.page(page)
    const trail = [...new Set([section?.title, ...titles])].filter(label => label && label !== title).join(" / ")
    return { id, title, icon, trail }
  })
})

async function load() {
  if (status.value === "loading" || status.value === "ready") return
  status.value = "loading"
  rank.value = await loadDocsSearch(appBase)
  status.value = rank.value ? "ready" : "error"
}

function recover(browse: boolean) {
  if (browse) searchTerm.value = ""
  document.getElementById(inputId)?.focus()
  if (!browse) void load()
}

watch(online, (connected) => {
  if (connected && open.value && status.value === "error") void load()
})
watch(open, (value) => {
  if (value) void load()
  else searchTerm.value = ""
}, { immediate: true })
useShortcut("mod+k", () => { open.value = true }, { description: "Search docs" })
useShortcut(() => field.value ? "mod+k" : null, () => { open.value = false }, () => ({ layer: field.value }))
</script>

<template>
  <Dialog v-model:open="open">
    <DialogBackdrop />
    <DialogContent class="vh-docs-search-modal">
      <DialogTitle class="sr-only">Search docs</DialogTitle>
      <Command v-model:query="searchTerm" :filter="false" auto-highlight>
        <div ref="field" class="vh-search-field">
          <Icon name="i-lucide-search" class="size-5 shrink-0 text-muted" />
          <CommandInput :id="inputId" aria-label="Search docs" placeholder="Search docs…" autocomplete="off" :spellcheck="false" />
          <Button variant="ghost" aria-label="Close search" class="size-10 justify-center p-0 pointer-coarse:size-11" @click="open = false">
            <kbd class="hidden min-w-8 normal-case sm:pointer-fine:inline-flex">Esc</kbd>
            <Icon name="i-lucide-x" class="size-5 shrink-0 sm:pointer-fine:hidden" />
          </Button>
        </div>
        <div v-if="status === 'error'" role="alert" class="vh-search-recovery">
          <div class="flex-1">
            <p class="font-medium">{{ !online ? 'You’re offline' : results.length && query ? 'Showing page matches only' : 'Search unavailable' }}</p>
            <p v-if="!online" class="text-muted">Search will retry when you reconnect.</p>
          </div>
          <div class="flex gap-1">
            <Button size="sm" variant="outline" class="pointer-coarse:min-h-11" @click="recover(false)">Retry search</Button>
            <Button v-if="query" size="sm" variant="ghost" class="pointer-coarse:min-h-11" @click="recover(true)">Browse sections</Button>
          </div>
        </div>
        <p v-else-if="status === 'loading' && query" role="status" :class="results.length ? 'sr-only' : 'p-4 text-sm text-muted'">Loading search…</p>
        <Empty v-else-if="query && !results.length" title="No matching pages" description="Try a shorter name or check the spelling.">
          <template #icon><Icon name="i-lucide-search-x" /></template>
        </Empty>
        <p v-if="!query" class="px-4 pt-3 text-xs font-medium text-muted">Browse docs</p>
        <CommandList v-show="results.length" aria-label="Search results">
          <CommandItem v-for="result in results" :key="result.id" :value="result.id" :label="result.title">
            <template #render="{ props, children }">
              <NuxtLink v-bind="props" :to="result.id" :prefetch="false" class="group" @click="open = false">
                <component :is="children" />
              </NuxtLink>
            </template>
            <Icon :name="result.icon || 'i-lucide-file-text'" class="size-5 shrink-0 text-muted" />
            <span class="min-w-0">
              <span class="vh-search-title block truncate">{{ result.title }}</span>
              <span v-if="result.trail" class="block truncate text-xs text-muted">{{ result.trail }}</span>
            </span>
            <Icon name="i-lucide-corner-down-left" class="ms-auto invisible hidden size-4 shrink-0 text-muted group-data-highlighted:visible sm:pointer-fine:block" />
          </CommandItem>
        </CommandList>
      </Command>
    </DialogContent>
  </Dialog>
</template>
