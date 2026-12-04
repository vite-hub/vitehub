<script setup lang="ts">
import { ChevronDownIcon } from "@lucide/vue"
import { models } from "#shared/models"
import { buttonVariants } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import type { PromptInputMessage } from "@/components/ui/prompt-input"
import { PromptInput, PromptInputAttach, PromptInputAttachments, PromptInputSubmit, PromptInputTextarea, PromptInputToolbar } from "@/components/ui/prompt-input"

defineProps<{ pending?: boolean }>()
const emit = defineEmits<{ submit: [message: PromptInputMessage], stop: [] }>()
const model = useChatModel()
</script>

<template>
  <PromptInput
    :pending="pending"
    accept="image/*,text/*,application/pdf,application/json"
    :max-files="5"
    :max-size="4 * 1024 * 1024"
    @submit="emit('submit', $event)"
    @stop="emit('stop')"
  >
    <PromptInputAttachments />
    <PromptInputTextarea placeholder="Ask about the docs, your notes, a page, or your email" />
    <PromptInputToolbar>
      <PromptInputAttach />
      <DropdownMenu>
        <DropdownMenuTrigger :class="buttonVariants({ variant: 'ghost', size: 'sm' })" class="text-muted-foreground" aria-label="Model">
          {{ models.find(item => item.id === model)?.label }}
          <ChevronDownIcon aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" class="w-48">
          <DropdownMenuRadioGroup :model-value="model" @update:model-value="value => model = models.find(item => item.id === value)?.id ?? model">
            <DropdownMenuRadioItem v-for="item in models" :key="item.id" :value="item.id">
              {{ item.label }}
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <PromptInputSubmit />
    </PromptInputToolbar>
  </PromptInput>
</template>
