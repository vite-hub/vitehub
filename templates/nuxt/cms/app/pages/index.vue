<script setup lang="ts">
import { contentField, contentHead } from "vite-hub/content/client"

const props = defineProps<{ site: { title: string, description?: string } }>()
const { data: journal, error } = await useFetch("/api/journal")
if (error.value) throw createError(error.value)
const base = useRuntimeConfig().app.baseURL
const origin = useRequestURL().origin
useHead(() => contentHead({ data: { ...journal.value?.home?.data, title: props.site.title }, url: base }, {
  site: { url: origin, name: props.site.title },
  defaults: { description: props.site.description, image: journal.value?.posts[0]?.cover },
  type: "website",
  rss: true,
}))
</script>

<template>
  <section v-if="journal">
    <h1 v-bind="contentField('home', 'title')" class="text-4xl tracking-tight text-balance sm:text-5xl">
      {{ journal.home?.data.title ?? site.title }}
    </h1>
    <div v-if="journal.home?.html" class="story mt-5" v-html="journal.home.html" />
    <p v-if="!journal.posts.length" class="mt-8 font-sans text-muted">No posts have been published yet.</p>
    <ol v-else class="mt-8 grid gap-9 sm:grid-cols-2 lg:grid-cols-3">
      <li v-for="(post, index) in journal.posts" :key="post.id" :class="{ 'lg:col-span-2 lg:row-span-2': !index }">
        <NuxtLink :to="post.url" class="group block">
          <img v-if="post.cover" :src="base + post.cover.slice(1)" :alt="post.alt ?? ''" :loading="index ? 'lazy' : 'eager'" class="mb-4 aspect-video w-full object-cover" />
          <PostDate v-if="post.date" :date="post.date" />
          <h2 class="mt-1 text-3xl tracking-tight text-balance underline-offset-4 group-hover:underline decoration-1" :class="{ 'lg:text-6xl': !index }">
            {{ post.title }}
          </h2>
        </NuxtLink>
      </li>
    </ol>
  </section>
</template>
