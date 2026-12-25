<script setup lang="ts">
const search = useDocsSearchResults()
const query = ref("")
const results = ref<Awaited<ReturnType<typeof search>>>([])
const input = useTemplateRef<HTMLInputElement>("input")

watch(query, async (value) => {
  const matches = await search(value, 5)
  if (query.value === value) results.value = matches
})
function open(path: string) {
  query.value = ""
  return navigateTo(path)
}
onMounted(() => window.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === "k") {
    event.preventDefault()
    input.value?.focus()
  }
}))
</script>

<template>
  <div class="flex min-h-screen">
    <nav aria-label="Host rail" class="flex w-14 flex-col items-center gap-4 border-r py-4">
      <NuxtLink to="/" aria-label="Host home">H</NuxtLink>
      <NuxtLink to="/docs" aria-label="Host docs">D</NuxtLink>
    </nav>
    <aside aria-label="Host sidebar" class="flex w-64 flex-col border-r p-3">
      <input ref="input" v-model="query" type="search" placeholder="Search ⌘K" aria-label="Search the docs" class="w-full rounded border px-2 py-1">
      <ul v-if="results.length" class="mt-2 grid gap-1 text-sm">
        <li v-for="result in results" :key="result.path">
          <a :href="result.path" @click.prevent="open(result.path)">{{ result.title }}</a>
          <span class="text-muted"> · {{ result.section }}</span>
        </li>
      </ul>
      <div class="mt-auto flex items-center gap-2 pt-4"><DocsFooterLinks /></div>
    </aside>
    <div class="min-w-0 flex-1">
      <DocsAppShell>
        <NuxtPage />
      </DocsAppShell>
    </div>
  </div>
</template>
