<script setup lang="ts">
const route = useRoute()
const path = computed(() => [route.params.path ?? []].flat().join("/"))
const { data: page } = await useFetch(() => `/api/help/${path.value}`)
if (!page.value) throw createError({ statusCode: 404, statusMessage: "Page not found", fatal: true })

useSeoMeta({ title: "Help" })
</script>

<template>
  <div class="mx-auto grid max-w-4xl gap-8 px-4 py-12 md:grid-cols-[10rem_1fr]">
    <nav :aria-label="t`Help`" class="flex gap-1 md:flex-col">
      <NuxtLink to="/help" class="rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-accent hover:text-foreground" exact-active-class="bg-accent text-foreground">{{ t`Overview` }}</NuxtLink>
      <NuxtLink to="/help/triage" class="rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-accent hover:text-foreground" exact-active-class="bg-accent text-foreground">{{ t`Triage` }}</NuxtLink>
    </nav>
    <div v-if="page" class="prose" v-html="page.html" />
  </div>
</template>
