<script setup lang="ts">
import "../core/vitehub.css";
import "./chat-session.css";
import { Chat } from "../chat/index.ts";
import type { ChatSessionProps, ChatSessionSlots } from "./types.ts";

defineOptions({ name: "ChatSession", inheritAttrs: false });
const { session, status = "ready" } = defineProps<ChatSessionProps>();
const slots = defineSlots<ChatSessionSlots>();
const chatSlots = () => (Object.keys(slots) as (keyof ChatSessionSlots)[])
  .filter((name) => name !== "header" && name !== "footer");
</script>

<template>
  <section v-bind="$attrs" data-slot="chat-session" :aria-label="typeof $attrs['aria-label'] === 'string' ? $attrs['aria-label'] : session.title ?? 'Agent session'" :data-session-id="session.id">
    <slot name="header" :session="session">
      <header v-if="session.title" data-slot="chat-session-header">
        <h2 data-slot="chat-session-title">{{ session.title }}</h2>
      </header>
    </slot>
    <Chat :messages="session.messages" :status="status">
      <template v-for="name in chatSlots()" #[name]="scope"><slot :name="name as never" v-bind="scope ?? {}" /></template>
    </Chat>
    <slot name="footer" :session="session" />
  </section>
</template>
