<script setup lang="ts">
import { contentField, contentHead } from "vite-hub/content/client"

const props = defineProps<{ site: { title: string, description?: string } }>()
const route = useRoute()
const { data: article, error } = await useFetch("/api/article", { query: { path: route.path } })
if (error.value) throw createError(error.value)
const dev = import.meta.dev
const base = useRuntimeConfig().app.baseURL
const origin = useRequestURL().origin
const home = computed(() => article.value?.collection === "home")
useHead(() => contentHead(home.value ? { data: { ...article.value?.data, title: props.site.title }, url: base } : article.value, {
  site: { url: origin, name: props.site.title },
  defaults: { description: props.site.description, image: article.value?.cover },
  type: home.value ? "website" : undefined,
  jsonLd: !home.value,
}))
</script>

<template>
  <article v-if="article" class="mx-auto max-w-3xl">
    <img v-if="article.cover" :src="article.previewCover ?? base + article.cover.slice(1)" :alt="article.alt ?? ''" class="mb-8 aspect-video w-full object-cover" />
    <h1 v-bind="home ? contentField('home', 'title') : contentField('pages', article.id, 'title')" class="text-5xl tracking-tight text-balance sm:text-6xl">{{ article.data.title }}</h1>
    <div class="story mt-6" v-html="article.html" />
    <aside v-if="dev && !home" class="mt-10 border-t border-default pt-5 font-sans text-sm leading-6 text-muted">
      <a href="?vitehub" class="text-default underline">Enable comments</a>, press C and click the headline.
      Comment <code>Title: Your new headline</code> to ask the Agent for a draft.
      <a :href="base + '_vitehub/console/content/pages/' + article.id.split('/').map(encodeURIComponent).join('/')" class="text-default underline">Review in Console</a>
    </aside>
  </article>
</template>
