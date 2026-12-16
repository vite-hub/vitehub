<script setup lang="ts">
import { contentField, contentHead } from "vite-hub/content/client"

const props = defineProps<{ site: { title: string, description?: string } }>()
const route = useRoute()
const { data: article, error } = await useFetch("/api/article", { query: { path: route.path } })
if (error.value) throw createError(error.value)
const dev = import.meta.dev
const base = useRuntimeConfig().app.baseURL
const origin = useRequestURL().origin
useHead(() => contentHead(article.value, {
  site: { url: origin, name: props.site.title },
  defaults: { description: props.site.description, image: article.value?.cover },
  rss: true,
  jsonLd: true,
}))
</script>

<template>
  <article v-if="article" class="mx-auto max-w-3xl">
    <img v-if="article.cover" :src="article.previewCover ?? base + article.cover.slice(1)" :alt="article.alt ?? ''" class="mb-8 aspect-video w-full object-cover" />
    <PostDate v-if="article.date" :date="article.date" />
    <h1 v-bind="contentField(article.collection, article.id, 'title')" class="mt-2 text-5xl tracking-tight text-balance sm:text-6xl">{{ article.data.title }}</h1>
    <div class="story mt-6" v-html="article.html" />
    <aside v-if="dev && article.collection === 'posts'" class="mt-10 border-t border-default pt-5 font-sans text-sm leading-6 text-muted">
      <a href="?vitehub" class="text-default underline">Enable comments</a>, press C and click the headline.
      Comment <code>Title: Your new headline</code> to ask the Agent for a draft.
      <a :href="base + '_vitehub/console/content/posts/' + article.id.split('/').map(encodeURIComponent).join('/')" class="text-default underline">Review in Console</a>
    </aside>
    <NuxtLink to="/" class="mt-10 inline-block font-sans text-sm hover:underline">← All posts</NuxtLink>
  </article>
</template>
