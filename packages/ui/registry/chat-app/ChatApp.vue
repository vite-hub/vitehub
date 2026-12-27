<script setup lang="ts">
import "../core/vitehub.css";
import "./chat-app.css";
import { computed, onBeforeUnmount, reactive } from "vue";
import { Button } from "../button/index.ts";
import { ChatSession } from "../chat-session/index.ts";
import { PromptInput } from "../prompt-input/index.ts";
import { chatAppStart, createChatApp } from "./demo.ts";

defineOptions({ name: "ChatApp" });
const view = reactive(chatAppStart());
const app = createChatApp(view);
const selected = computed(app.selected);

onBeforeUnmount(app.stop);
</script>

<template>
  <div data-slot="chat-app">
    <div data-slot="chat-app-layout">
      <nav data-slot="chat-app-sessions" aria-label="Chat sessions">
        <Button
          v-for="session in view.sessions"
          :key="session.id"
          :variant="session.id === view.selectedId ? 'soft' : 'ghost'"
          size="sm"
          :aria-current="session.id === view.selectedId ? 'page' : undefined"
          @click="app.select(session.id)"
        >
          <span data-slot="chat-app-session-title">{{ session.title }}</span>
        </Button>
      </nav>
      <ChatSession :session="selected" :status="view.status">
        <template #composer>
          <p v-if="selected.messages.length === 0" data-slot="chat-app-empty">Ask a question or attach a log file.</p>
          <PromptInput
            :key="selected.id"
            v-model="view.input"
            v-model:files="view.files"
            accept="image/*,.txt,.log"
            :status="view.status"
            placeholder="Message the Agent…"
            @submit="app.submit"
            @stop="app.stop"
          />
        </template>
      </ChatSession>
    </div>
  </div>
</template>
