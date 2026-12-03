<script setup lang="ts">
import { Chat } from "@ai-sdk/vue"
import { DefaultChatTransport, getToolName, isToolUIPart } from "ai"
import type { FileUIPart } from "ai"
import { CheckIcon, CopyIcon, FileIcon } from "@lucide/vue"
import { buttonVariants } from "@/components/ui/button"
import { Message, MessageActions, MessageContent, MessageMarkdown } from "@/components/ui/message"
import { MessageList, MessageListScrollButton } from "@/components/ui/message-list"
import type { PromptInputMessage } from "@/components/ui/prompt-input"
import { toast } from "@/components/ui/toast"
import { ToolCall } from "@/components/ui/tool-call"

const id = String(useRoute().params.id)
const draft = useState<PromptInputMessage | null>("draft", () => null)
const model = useChatModel()

const { data: saved, error } = await useFetch(`/api/chats/${id}`, { immediate: !draft.value })
if (error.value && error.value.statusCode !== 404) throw createError({ statusCode: error.value.statusCode ?? 500, statusMessage: error.value.statusMessage, fatal: true })

useSeoMeta({ title: () => saved.value?.title ?? "New chat" })

const chat = new Chat({
  id,
  messages: saved.value?.messages ?? [],
  transport: new DefaultChatTransport({
    api: `/api/chats/${id}`,
    prepareSendMessagesRequest: ({ messages }) => ({ body: { model: model.value, message: messages.at(-1) } }),
  }),
  onFinish: () => refreshNuxtData("chats"),
  onError: (error) => {
    let body: unknown
    try {
      body = JSON.parse(error.message)
    }
    catch {
      toast.error(error.message)
      return
    }
    const message = body && typeof body === "object" && "message" in body && typeof body.message === "string"
      ? body.message
      : error.message
    toast.error(message)
  },
})

const pending = computed(() => chat.status === "submitted" || chat.status === "streaming")
const copied = ref<string>()

async function send({ text, files }: PromptInputMessage) {
  let attachments: FileUIPart[] = []
  if (files.length > 0) {
    const body = new FormData()
    for (const file of files) body.append("files", file)
    try {
      const uploaded = await $fetch("/api/attachments", { method: "POST", body })
      attachments = uploaded.map(file => ({ type: "file", ...file }))
    }
    catch (error) {
      toast.error(error instanceof Error ? error.message : "The upload failed.")
      return
    }
  }
  await chat.sendMessage(text ? { text, files: attachments } : { files: attachments })
}

async function copy(messageId: string, text: string) {
  await navigator.clipboard.writeText(text)
  copied.value = messageId
  setTimeout(() => copied.value = undefined, 1500)
}

onMounted(() => {
  if (!draft.value) return
  const message = draft.value
  draft.value = null
  send(message)
})
</script>

<template>
  <MessageList label="Conversation">
    <Message v-for="message in chat.messages" :key="message.id" :from="message.role">
      <template v-for="(part, index) in message.parts" :key="`${message.id}-${index}`">
        <MessageContent v-if="part.type === 'text' && message.role === 'user'">
          {{ part.text }}
        </MessageContent>
        <MessageMarkdown v-else-if="part.type === 'text'" :value="part.text" :streaming="part.state === 'streaming'" />
        <a
          v-else-if="part.type === 'file'"
          :href="part.url"
          target="_blank"
          class="block max-w-60 overflow-hidden rounded-lg border text-sm no-underline hover:bg-accent"
        >
          <img v-if="part.mediaType.startsWith('image/')" :src="part.url" :alt="part.filename ?? 'Attachment'" class="block h-40 w-60 max-w-full bg-muted object-cover">
          <span v-else class="flex items-center gap-2 px-3 py-2">
            <FileIcon aria-hidden="true" class="size-4 shrink-0 text-muted-foreground" />
            <span class="truncate">{{ part.filename ?? "Attachment" }}</span>
          </span>
        </a>
        <ToolCall
          v-else-if="isToolUIPart(part)"
          :name="getToolName(part)"
          :state="part.state"
          :input="part.input"
          :output="part.state === 'output-available' ? part.output : undefined"
          :error-text="part.state === 'output-error' ? part.errorText : undefined"
        />
      </template>
      <MessageActions v-if="message.role === 'assistant' && !(pending && message.id === chat.lastMessage?.id)">
        <button
          type="button"
          :class="buttonVariants({ variant: 'ghost', size: 'icon-xs' })"
          :aria-label="copied === message.id ? 'Copied' : 'Copy answer'"
          @click="copy(message.id, message.parts.map(part => part.type === 'text' ? part.text : '').join('\n\n').trim())"
        >
          <CheckIcon v-if="copied === message.id" aria-hidden="true" />
          <CopyIcon v-else aria-hidden="true" />
        </button>
      </MessageActions>
    </Message>
    <p v-if="chat.status === 'submitted'" class="m-0 animate-pulse text-sm text-muted-foreground motion-reduce:animate-none" role="status">
      Thinking…
    </p>
    <MessageListScrollButton />
  </MessageList>
  <div class="mx-auto w-full max-w-3xl px-4 pb-4">
    <ChatPrompt :pending="pending" @submit="send" @stop="chat.stop()" />
  </div>
</template>
