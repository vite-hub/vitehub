<script setup lang="ts">
import { SparklesIcon } from "@lucide/vue"
import type { AssistantAnswer } from "~~/server/api/dashboard/assistant/last.get"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetHeader } from "@/components/ui/sheet"
import SheetTitle from "@/components/ui/sheet/SheetTitle.vue"
import { Textarea } from "@/components/ui/textarea"

const open = defineModel<boolean>("open", { default: false })

const { data: stored } = useStoredFetch<AssistantAnswer | null>("/api/dashboard/assistant/last", { default: () => null })
const answer = ref<AssistantAnswer>()
const last = computed(() => answer.value ?? stored.value)
const prompt = ref("")
const pending = ref(false)
const failure = ref("")

async function ask() {
  if (!prompt.value.trim()) return
  pending.value = true
  failure.value = ""
  try {
    answer.value = await $fetch<AssistantAnswer>("/api/dashboard/assistant", { method: "POST", body: { prompt: prompt.value } })
    prompt.value = ""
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
  <Sheet v-model:open="open" side="right">
    <SheetContent class="w-96" data-testid="assistant">
      <SheetHeader>
        <SheetTitle class="flex items-center gap-2"><SparklesIcon class="size-4" aria-hidden="true" />{{ t`Assistant` }}</SheetTitle>
        <SheetDescription>{{ t`Ask about the inbox. The assistant reads it with the app's MCP tools.` }}</SheetDescription>
      </SheetHeader>
      <section v-if="last" class="flex flex-col gap-2 rounded-lg border bg-ui-bg-muted p-3" aria-live="polite">
        <p class="text-xs text-muted-foreground">{{ last.prompt }}</p>
        <p class="text-sm text-pretty" data-testid="assistant-answer">{{ last.text }}</p>
      </section>
      <p v-else class="text-sm text-muted-foreground">{{ t`Try: how much feedback is open?` }}</p>
      <form class="mt-auto flex flex-col gap-2" @submit.prevent="ask">
        <Textarea
          v-model="prompt"
          name="prompt"
          rows="3"
          :placeholder="t`How much feedback is open?`"
          :aria-label="t`Question`"
          @keydown.enter.exact.prevent="ask"
        />
        <p v-if="failure" role="alert" class="text-sm text-vh-text-error">{{ failure }}</p>
        <Button type="submit" :disabled="pending || !prompt.trim()" :aria-busy="pending || undefined">{{ pending ? t`Thinking` : t`Ask` }}</Button>
      </form>
    </SheetContent>
  </Sheet>
</template>
