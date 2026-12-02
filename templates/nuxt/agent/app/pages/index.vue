<script setup lang="ts">
import { BookOpenIcon, GlobeIcon, MailIcon, NotebookPenIcon } from "@lucide/vue"
import type { PromptInputMessage } from "@/components/ui/prompt-input"

useSeoMeta({ title: "Agent", description: "A personal assistant that searches your docs, keeps notes, reads pages, and checks your email." })

const draft = useState<PromptInputMessage | null>("draft", () => null)

const suggestions = [
  { icon: BookOpenIcon, text: "What do the docs say about the rate limit?" },
  { icon: NotebookPenIcon, text: "Save a note with ideas for next week" },
  { icon: GlobeIcon, text: "Read the page at example.com and summarize it" },
  { icon: MailIcon, text: "Check my email from the last week" },
]

function start(message: PromptInputMessage) {
  draft.value = message
  return navigateTo(`/chat/${crypto.randomUUID()}`)
}
</script>

<template>
  <div class="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center gap-6 px-4 pb-[12vh]">
    <h1 class="text-center text-2xl font-semibold text-balance">
      What can I help with?
    </h1>
    <ChatPrompt @submit="start" />
    <ul class="grid gap-2 sm:grid-cols-2">
      <li v-for="suggestion in suggestions" :key="suggestion.text">
        <button
          type="button"
          class="flex w-full cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2.5 text-start text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          @click="start({ text: suggestion.text, files: [] })"
        >
          <component :is="suggestion.icon" aria-hidden="true" class="size-4 shrink-0" />
          {{ suggestion.text }}
        </button>
      </li>
    </ul>
  </div>
</template>
