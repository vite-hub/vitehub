<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import type { UIMessage } from "ai";

const message: UIMessage = {
  id: "assistant-message",
  role: "assistant",
  parts: [{
    type: "text",
    text: "I checked the current branch. The focused tests pass and the worktree is clean.",
  }],
};
</script>

<template>
  <ChatMessage :message="message">
    <template #actions>
      <Button aria-label="Copy message" data-variant="ghost"><Icon name="i-lucide-copy" /></Button>
    </template>
  </ChatMessage>
</template>
