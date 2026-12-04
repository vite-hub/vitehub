<script setup lang="ts">
import { NotebookPenIcon, PlusIcon } from "@lucide/vue"
import { Badge } from "@/components/ui/badge"
import { buttonVariants } from "@/components/ui/button"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"

definePageMeta({ layout: "dashboard" })
useSeoMeta({ title: "Posts" })

const { data: posts } = await useFetch("/api/dashboard/posts", { default: () => [] })
const states = { published: "success", changed: "warning", draft: "default" } as const
</script>

<template>
  <div class="mx-auto flex w-full max-w-3xl flex-col gap-4">
    <div class="flex items-center justify-between gap-2">
      <p class="text-sm text-muted-foreground">{{ t`Drafts stay private until you publish them.` }}</p>
      <NuxtLink to="/dashboard/posts/new" :class="buttonVariants({ size: 'sm' })">
        <PlusIcon aria-hidden="true" />
        {{ t`New post` }}
      </NuxtLink>
    </div>
    <Empty v-if="!posts.length" class="border">
      <EmptyHeader>
        <EmptyMedia><NotebookPenIcon aria-hidden="true" /></EmptyMedia>
        <EmptyTitle>{{ t`No posts yet` }}</EmptyTitle>
        <EmptyDescription>{{ t`Write about what shipped. Readers comment on each post.` }}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <NuxtLink to="/dashboard/posts/new" :class="buttonVariants({ variant: 'outline', size: 'sm' })">{{ t`Write the first post` }}</NuxtLink>
      </EmptyContent>
    </Empty>
    <ul v-else class="flex flex-col divide-y rounded-lg border">
      <li v-for="post in posts" :key="post.id">
        <NuxtLink :to="`/dashboard/posts/${post.id}`" class="flex items-center gap-3 p-4 hover:bg-ui-bg-muted">
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <span class="truncate text-sm font-medium">{{ post.title }}</span>
            <time :datetime="post.date" class="text-xs text-muted-foreground tabular-nums">{{ post.date }}</time>
          </div>
          <Badge :variant="states[post.state]">{{ post.state === "published" ? t`Published` : post.state === "changed" ? t`Changed` : t`Draft` }}</Badge>
        </NuxtLink>
      </li>
    </ul>
  </div>
</template>
