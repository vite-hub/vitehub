<script setup lang="ts">
import type { UIMessage } from "ai";
import { Chat } from "../../registry/chat/index.ts";
import { ChatMessage } from "../../registry/chat-message/index.ts";
import { ChatSession } from "../../registry/chat-session/index.ts";

defineProps<{ show: boolean }>();
const message: UIMessage = { id: "answer", parts: [{ type: "text", text: "Original" }], role: "assistant" };
const messages = [message];
const session = { id: "session", messages };
</script>

<template>
  <Chat id="chat" :messages="messages">
    <template v-if="show" #actions="{ message }"><span data-test="actions">{{ message.id }}</span></template>
    <template v-if="show" #composer><span data-test="composer">Composer</span></template>
    <template v-if="show" #scroll-button><span data-test="scroll">Scroll</span></template>
    <template v-if="show" #default><span data-test="default">Extra</span></template>
  </Chat>
  <ChatMessage :message="message">
    <template v-if="show" #text><span data-test="text">Custom text</span></template>
  </ChatMessage>
  <ChatSession :session="session">
    <template v-if="show" #composer><span data-test="session-composer">Session composer</span></template>
  </ChatSession>
</template>
