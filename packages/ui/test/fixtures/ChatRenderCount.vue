<script setup lang="ts">
import type { ChatStatus, UIMessage } from "ai";
import { ChatSession } from "../../registry/chat-session/index.ts";

defineProps<{ draft: string; label: string; messages: UIMessage[]; showLeading?: boolean; status: ChatStatus }>();
</script>

<template>
  <ChatSession :session="{ id: 'session', messages }" :status="status">
    <template v-if="showLeading" #leading="{ message }"><span data-test="leading">{{ message.role }}</span></template>
    <template #actions="{ message }"><span data-test="actions">{{ label }} {{ message.id }}</span></template>
    <template #composer><textarea :value="draft" /></template>
  </ChatSession>
</template>
