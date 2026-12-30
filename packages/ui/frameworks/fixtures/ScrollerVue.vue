<script setup lang="ts">
import type { ChatStatus, UIMessage } from "ai";
import { ref } from "vue";
import { Chat } from "../../registry/chat/index.ts";
import { extend, initial, message, older } from "./scroller-messages.ts";

const messages = ref<UIMessage[]>(initial());
const status = ref<ChatStatus>("ready");

Object.assign(window, {
  scroller: {
    grow: (id: string, text: string) => { messages.value = extend(messages.value, id, text); },
    prepend: (count: number) => { messages.value = older(messages.value, count); },
    send: (id: string, text: string) => { messages.value = [...messages.value, message(id, "user", text)]; },
    setStatus: (next: ChatStatus) => { status.value = next; },
  },
});
</script>

<template>
  <div style="height: 20rem; min-width: 0">
    <Chat :messages="messages" :status="status" />
  </div>
</template>
