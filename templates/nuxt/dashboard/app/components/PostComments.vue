<script setup lang="ts">
import { MessageSquareIcon } from "@lucide/vue"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import type { CommentThread } from "vite-hub/comments"

const props = defineProps<{ page: string }>()
const { user } = useUserSession()
const { locale } = useLocale()

const guest = useCookie<{ id: string, name: string }>("comments-guest", { default: () => ({ id: crypto.randomUUID(), name: "" }), maxAge: 60 * 60 * 24 * 365 })
const body = ref("")
const pending = ref(false)
const failure = ref("")

const { data: threads, refresh } = await useFetch<{ data: CommentThread[] }>("/_vitehub/comments/threads", {
  query: { page: props.page },
  default: () => ({ data: [] }),
})
const messages = computed(() => threads.value.data.flatMap(thread => thread.messages).sort((a, b) => a.createdAt - b.createdAt))

async function send() {
  if (!body.value.trim()) return
  pending.value = true
  failure.value = ""
  try {
    await $fetch("/_vitehub/comments/threads", {
      method: "POST",
      body: { page: props.page, anchor: { kind: "page" }, body: body.value },
      headers: user.value ? {} : { "x-vitehub-comments-guest-id": guest.value.id, "x-vitehub-comments-guest-name": guest.value.name },
    })
    body.value = ""
    await refresh()
  }
  catch (error) {
    failure.value = error instanceof Error ? error.message : String(error)
  }
  finally {
    pending.value = false
  }
}
</script>

<template>
  <section class="flex flex-col gap-4 border-t pt-8" aria-labelledby="comments-title">
    <h2 id="comments-title" class="flex items-center gap-2 font-semibold">
      <MessageSquareIcon class="size-4 text-muted-foreground" aria-hidden="true" />
      {{ t`Comments` }}
      <span class="text-sm font-normal text-muted-foreground tabular-nums">{{ messages.length }}</span>
    </h2>
    <ul v-if="messages.length" class="flex flex-col gap-4">
      <li v-for="message in messages" :key="message.id" class="flex gap-3">
        <Avatar class="size-7">
          <AvatarImage v-if="message.author.image" :src="message.author.image" alt="" />
          <AvatarFallback class="text-xs">{{ (message.author.name ?? "?").slice(0, 1).toUpperCase() }}</AvatarFallback>
        </Avatar>
        <div class="flex min-w-0 flex-col gap-0.5">
          <p class="text-sm">
            <span class="font-medium">{{ message.author.name ?? t`Guest` }}</span>
            <NuxtTime :datetime="message.createdAt" :locale="locale" date-style="medium" class="ms-2 text-xs text-muted-foreground" />
          </p>
          <p class="text-sm break-words whitespace-pre-line">{{ message.body }}</p>
        </div>
      </li>
    </ul>
    <p v-else class="text-sm text-muted-foreground">{{ t`No comments yet. Start the conversation.` }}</p>
    <form class="flex flex-col gap-3" @submit.prevent="send">
      <div v-if="!user" class="grid gap-1.5 sm:max-w-xs">
        <Label for="comment-name">{{ t`Your name` }}</Label>
        <Input id="comment-name" v-model="guest.name" autocomplete="name" required />
      </div>
      <Label for="comment-body" class="sr-only">{{ t`Comment` }}</Label>
      <Textarea id="comment-body" v-model="body" required :placeholder="t`Write a comment`" @keydown.meta.enter="send" @keydown.ctrl.enter="send" />
      <p v-if="failure" role="alert" class="text-sm text-vh-text-error">{{ failure }}</p>
      <Button type="submit" class="self-end" :disabled="pending || !body.trim() || (!user && !guest.name.trim())">{{ t`Comment` }}</Button>
    </form>
  </section>
</template>
