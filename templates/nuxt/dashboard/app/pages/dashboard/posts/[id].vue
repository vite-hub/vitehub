<script setup lang="ts">
import { ArrowLeftIcon } from "@lucide/vue"
import { t } from "vite-hub/i18n"
import { Button, buttonVariants } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"

definePageMeta({ layout: "dashboard" })

const route = useRoute()
const isNew = route.params.id === "new"
const { data: post } = await useFetch(`/api/dashboard/posts/${route.params.id}`, { immediate: !isNew })
if (!isNew && !post.value) throw createError({ statusCode: 404, statusMessage: "Post not found" })
const digest = ref(post.value?.digest ?? null)
const form = reactive({
  id: isNew ? "" : String(route.params.id),
  title: post.value?.title ?? "",
  description: post.value?.description ?? "",
  date: post.value?.date ?? new Date().toISOString().slice(0, 10),
  body: post.value?.body ?? "",
})
const pending = ref(false)

const slug = computed(() => form.id || form.title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""))

async function save(publish: boolean) {
  pending.value = true
  try {
    const { title, description, date, body } = form
    const saved = await $fetch(`/api/dashboard/posts/${slug.value}`, { method: "PUT", body: { title, description, date, body, publish, ifDigest: digest.value } })
    digest.value = saved.digest
    toast.success(publish ? t`Published. Readers see it on the blog.` : t`Draft saved.`)
    if (isNew) await navigateTo(`/dashboard/posts/${slug.value}`, { replace: true })
  }
  catch (error) {
    toast.error(error instanceof Error ? error.message : String(error))
  }
  finally {
    pending.value = false
  }
}

useSeoMeta({ title: () => form.title || "New post" })
</script>

<template>
  <form class="mx-auto flex w-full max-w-3xl flex-col gap-4" @submit.prevent="save(false)">
    <NuxtLink to="/dashboard/posts" :class="buttonVariants({ variant: 'ghost', size: 'sm' })" class="self-start">
      <ArrowLeftIcon aria-hidden="true" />
      {{ t`Posts` }}
    </NuxtLink>
    <div class="grid gap-4 sm:grid-cols-[1fr_10rem]">
      <div class="grid gap-1.5">
        <Label for="post-title">{{ t`Title` }}</Label>
        <Input id="post-title" v-model="form.title" required />
      </div>
      <div class="grid gap-1.5">
        <Label for="post-date">{{ t`Date` }}</Label>
        <Input id="post-date" v-model="form.date" type="date" required />
      </div>
    </div>
    <div class="grid gap-1.5">
      <Label for="post-description">{{ t`Summary` }}</Label>
      <Input id="post-description" v-model="form.description" />
    </div>
    <div class="grid gap-1.5">
      <Label for="post-body">{{ t`Markdown` }}</Label>
      <Textarea id="post-body" v-model="form.body" rows="16" class="font-mono" />
    </div>
    <p v-if="slug" class="text-xs text-muted-foreground">{{ t`Address: /blog/${slug}` }}</p>
    <div class="flex flex-wrap justify-end gap-2">
      <Button type="submit" variant="outline" :disabled="pending || !slug">{{ t`Save draft` }}</Button>
      <Button type="button" :disabled="pending || !slug" @click="save(true)">{{ t`Publish` }}</Button>
    </div>
  </form>
</template>
