<script setup lang="ts">
import type { ChatStatus, UIMessage } from "ai";
import { Chat } from "../../registry/chat/index.ts";

defineProps<{ draft: string; label: string; messages: UIMessage[]; status: ChatStatus }>();
</script>

<template>
  <Chat :messages="messages" :status="status">
    <template #actions="{ message }"><span data-test="actions">{{ label }} {{ message.id }}</span></template>
    <template #composer><textarea :value="draft" /></template>
  </Chat>
  <Chat :messages="messages" :status="status">
    <template #message="{ message, index }"><p data-test="message">{{ label }} {{ index }} {{ message.id }}</p></template>
    <template #composer><textarea :value="draft" /></template>
  </Chat>
</template>
