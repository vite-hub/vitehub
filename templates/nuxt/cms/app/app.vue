<script setup lang="ts">
import { contentField } from "vite-hub/content/client"

const { data: site, error } = await useFetch("/api/site")
if (error.value) throw createError(error.value)
const base = useRuntimeConfig().app.baseURL
const dev = import.meta.dev
useHead({ link: [{ rel: "icon", href: base + "favicon.svg" }] })
</script>

<template>
  <div v-if="site" class="mx-auto flex min-h-dvh max-w-6xl flex-col px-5 sm:px-10">
    <header class="flex flex-wrap items-center justify-between gap-4 border-b border-default py-6 sm:py-8">
      <NuxtLink to="/" class="flex items-center gap-3 text-3xl tracking-tight sm:text-4xl">
        <span aria-hidden="true" class="size-5 rounded-full bg-[var(--sun)] sm:size-6" />
        <span v-bind="contentField('settings', 'title')">{{ site.title }}</span>
      </NuxtLink>
      <nav class="flex flex-wrap gap-x-6 gap-y-3 font-sans text-sm">
        <NuxtLink v-for="page in site.pages" :key="page.url" :to="page.url">{{ page.title }}</NuxtLink>
        <a :href="base + 'rss.xml'">RSS</a>
      </nav>
    </header>
    <main class="flex-1 py-9 md:py-14">
      <NuxtPage :site="site" />
    </main>
    <footer class="flex flex-wrap justify-between gap-4 border-t border-default py-6 font-sans text-sm text-muted">
      <p v-bind="contentField('settings', 'description')">{{ site.description }}</p>
      <a v-if="dev" :href="base + 'admin'">Open Console</a>
    </footer>
  </div>
</template>
