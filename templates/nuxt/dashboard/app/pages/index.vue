<script setup lang="ts">
import { ArrowRightIcon } from "@lucide/vue"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"

const [{ data: stats }, { data: posts }] = await Promise.all([useFetch("/api/stats"), useFetch("/api/blog")])

useSeoMeta({ description: "Tell the team what works and what does not. Read what shipped on the blog." })
</script>

<template>
  <div>
    <section class="mx-auto grid max-w-5xl gap-10 px-4 py-12 md:grid-cols-[1fr_26rem] md:py-20">
      <div class="flex flex-col gap-6">
        <div class="flex flex-col gap-3">
          <h1 class="text-3xl font-semibold tracking-tight text-balance md:text-4xl">{{ t`Tell us what to build next.` }}</h1>
          <p class="max-w-prose text-pretty text-muted-foreground">
            {{ t`Every message goes to the team inbox. We plan the work in the open and write about what shipped.` }}
          </p>
        </div>
        <dl class="grid max-w-md grid-cols-3 gap-4 border-y py-4">
          <div>
            <dt class="text-xs text-muted-foreground">{{ t`Shipped` }}</dt>
            <dd class="mt-1 text-2xl font-semibold tabular-nums">{{ stats?.shipped ?? 0 }}</dd>
          </div>
          <div>
            <dt class="text-xs text-muted-foreground">{{ t`Planned` }}</dt>
            <dd class="mt-1 text-2xl font-semibold tabular-nums">{{ stats?.planned ?? 0 }}</dd>
          </div>
          <div>
            <dt class="text-xs text-muted-foreground">{{ t`Customers` }}</dt>
            <dd class="mt-1 text-2xl font-semibold tabular-nums">{{ stats?.customers ?? 0 }}</dd>
          </div>
        </dl>
        <div v-if="posts?.length" class="flex flex-col gap-2">
          <h2 class="text-sm font-medium text-muted-foreground">{{ t`From the blog` }}</h2>
          <ul class="flex flex-col">
            <li v-for="post in posts.slice(0, 3)" :key="post.id">
              <NuxtLink :to="`/blog/${post.id}`" class="group flex items-baseline gap-3 rounded-md py-2">
                <time :datetime="post.date" class="w-20 shrink-0 text-xs text-muted-foreground tabular-nums">{{ post.date }}</time>
                <span class="text-sm font-medium group-hover:underline">{{ post.title }}</span>
                <ArrowRightIcon class="ms-auto size-4 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" aria-hidden="true" />
              </NuxtLink>
            </li>
          </ul>
        </div>
      </div>
      <Card id="feedback" class="scroll-mt-20 self-start">
        <CardHeader>
          <CardTitle>{{ t`Send feedback` }}</CardTitle>
          <CardDescription>{{ t`A bug, an idea, or a question. We answer by email.` }}</CardDescription>
        </CardHeader>
        <CardContent>
          <FeedbackForm />
        </CardContent>
      </Card>
    </section>
  </div>
</template>
