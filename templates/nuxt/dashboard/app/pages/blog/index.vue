<script setup lang="ts">
import { NewspaperIcon } from "@lucide/vue"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"

const { data: posts } = await useFetch("/api/blog", { default: () => [] })

useSeoMeta({ title: "Blog", description: "What the team shipped, and why." })
</script>

<template>
  <div class="mx-auto flex max-w-2xl flex-col gap-8 px-4 py-12">
    <div class="flex flex-col gap-2">
      <h1 class="text-2xl font-semibold tracking-tight">{{ t`Blog` }}</h1>
      <p class="text-muted-foreground">{{ t`What the team shipped, and why.` }}</p>
    </div>
    <Empty v-if="!posts.length" class="border">
      <EmptyHeader>
        <EmptyMedia><NewspaperIcon /></EmptyMedia>
        <EmptyTitle>{{ t`No posts yet` }}</EmptyTitle>
        <EmptyDescription>{{ t`Team members write posts in the dashboard.` }}</EmptyDescription>
      </EmptyHeader>
    </Empty>
    <ol v-else class="flex flex-col divide-y">
      <li v-for="post in posts" :key="post.id">
        <NuxtLink :to="`/blog/${post.id}`" class="group flex flex-col gap-1 py-5">
          <time :datetime="post.date" class="text-xs text-muted-foreground tabular-nums">{{ post.date }}</time>
          <h2 class="font-medium group-hover:underline">{{ post.title }}</h2>
          <p v-if="post.description" class="text-sm text-muted-foreground">{{ post.description }}</p>
        </NuxtLink>
      </li>
    </ol>
  </div>
</template>
