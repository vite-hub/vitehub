<script setup lang="ts">
import "../core/vitehub.css";
import "./chat-session.css";
import { h } from "vue";
import { Chat } from "../chat/index.ts";
import type { ChatSessionProps, ChatSessionSlots } from "./types.ts";

defineOptions({ name: "ChatSession", inheritAttrs: false });
const { session, status = "ready" } = defineProps<ChatSessionProps>();
const slots = defineSlots<ChatSessionSlots>();
const chat = () => {
  const { header: _header, footer: _footer, ...chatSlots } = slots;
  return h(Chat, { messages: session.messages, status }, chatSlots);
};
</script>

<template>
  <section v-bind="$attrs" data-slot="chat-session" :aria-label="typeof $attrs['aria-label'] === 'string' ? $attrs['aria-label'] : session.title ?? 'Agent session'" :data-session-id="session.id">
    <slot name="header" :session="session">
      <header v-if="session.title" data-slot="chat-session-header">
        <h2 data-slot="chat-session-title">{{ session.title }}</h2>
      </header>
    </slot>
    <component :is="chat()" />
    <slot name="footer" :session="session" />
  </section>
</template>
