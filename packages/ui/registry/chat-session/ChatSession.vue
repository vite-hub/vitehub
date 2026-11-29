<script setup lang="ts">
import "../core/vitehub.css";
import "./chat-session.css";
import { computed, useAttrs, useSlots } from "vue";
import { Chat } from "../chat/index.ts";
import type { ChatSessionProps, ChatSessionSlots } from "./types.ts";

defineOptions({ name: "ChatSession", inheritAttrs: false });
const { session, status = "ready" } = defineProps<ChatSessionProps>();
defineSlots<ChatSessionSlots>();
const attrs = useAttrs();
const slots = useSlots();
const chatSlots = computed(() => Object.keys(slots).filter((name) => name !== "header" && name !== "footer"));
</script>

<template>
  <section v-bind="attrs" data-slot="chat-session" :aria-label="attrs['aria-label'] ?? session.title ?? 'Agent session'" :data-session-id="session.id">
    <slot name="header" :session="session">
      <header v-if="session.title" data-slot="chat-session-header">
        <h2 data-slot="chat-session-title">{{ session.title }}</h2>
      </header>
    </slot>
    <Chat :messages="session.messages" :status="status">
      <template v-for="name in chatSlots" #[name]="scope"><slot :name="name" v-bind="scope ?? {}" /></template>
    </Chat>
    <slot name="footer" :session="session" />
  </section>
</template>
