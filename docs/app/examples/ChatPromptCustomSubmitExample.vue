<script setup lang="ts">
import { Button, Icon } from "@vite-hub/ui";
import { ref } from "vue";

const input = ref("");
const sent = ref<string[]>([]);
</script>

<template>
  <div class="space-y-3">
    <PromptInput
      v-model="input"
      placeholder="Write a release note…"
      status="ready"
      @submit="sent.push($event.text); input = ''"
    >
      <template #default="{ canSubmit, preparing }">
        <PromptInputAttachments />
        <PromptInputTextarea />
        <PromptInputToolbar>
          <PromptInputAttach />
          <Button variant="solid"
            class="ms-auto"
            type="submit"
            label="Publish"
            size="sm"
            :loading="preparing"
            :disabled="!canSubmit"
          >
            <template #trailing><Icon name="i-lucide-arrow-up" /></template>
          </Button>
        </PromptInputToolbar>
      </template>
    </PromptInput>
    <ul v-if="sent.length" class="space-y-1 text-xs text-muted">
      <li v-for="(text, index) in sent" :key="index">Published: {{ text }}</li>
    </ul>
  </div>
</template>
