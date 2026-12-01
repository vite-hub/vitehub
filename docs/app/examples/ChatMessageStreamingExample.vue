<script setup lang="ts">
import { Avatar, AvatarFallback } from "@ui-sdk/vue/avatar";
import type { UIMessage } from "ai";

const message: UIMessage = {
  id: "assistant-streaming",
  role: "assistant",
  parts: [
    { type: "reasoning", text: "Find the root cause before proposing a fix.", state: "streaming" },
    { type: "text", text: "The queue consumer retries the job, but the lock", state: "streaming" },
  ],
};
</script>

<template>
  <ChatMessage :message="message" streaming>
    <template #leading>
      <Avatar><AvatarFallback><Icon name="i-lucide-bot" aria-label="Agent" /></AvatarFallback></Avatar>
    </template>
  </ChatMessage>
</template>
