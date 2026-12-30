<script setup lang="ts">
import type { ChatStatus, UIMessage } from "ai";
import { ChatSession } from "../../registry/chat-session/index.ts";

defineProps<{ draft: string; label: string; messages: UIMessage[]; status: ChatStatus }>();
</script>

<template>
  <ChatSession :session="{ id: 'session', messages }" :status="status">
    <template #actions="{ message }"><span data-test="actions">{{ label }} {{ message.id }}</span></template>
    <template #composer><textarea :value="draft" /></template>
  </ChatSession>
</template>
