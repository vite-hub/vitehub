<script setup lang="ts">
import { ArrowLeftIcon } from "@lucide/vue"

const route = useRoute()
const { data: post } = await useFetch(`/api/blog/${route.params.id}`)
if (!post.value) throw createError({ statusCode: 404, statusMessage: "Post not found", fatal: true })

useSeoMeta({ title: post.value.title, description: post.value.description })
</script>

<template>
  <article v-if="post" class="mx-auto flex max-w-2xl flex-col gap-8 px-4 py-12">
    <header class="flex flex-col gap-3">
      <NuxtLink to="/blog" class="flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeftIcon class="size-4" aria-hidden="true" />
        {{ t`Blog` }}
      </NuxtLink>
      <time :datetime="post.date" class="text-sm text-muted-foreground tabular-nums">{{ post.date }}</time>
      <h1 class="text-3xl font-semibold tracking-tight text-balance">{{ post.title }}</h1>
      <p v-if="post.description" class="text-lg text-pretty text-muted-foreground">{{ post.description }}</p>
    </header>
    <div class="prose [--comark-grain:none]" v-html="post.html" />
    <PostComments :page="route.path" />
  </article>
</template>
