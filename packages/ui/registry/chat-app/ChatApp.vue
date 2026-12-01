<script setup lang="ts">
import "./chat-app.css";
import type { ChatStatus, FileUIPart, UIMessage } from "ai";
import { computed, onBeforeUnmount, ref } from "vue";
import { Button } from "../button/index.ts";
import { ChatSession } from "../chat-session/index.ts";
import type { ChatSessionValue } from "../chat-session/index.ts";
import { PromptInput } from "../prompt-input/index.ts";
import type { PromptInputSubmitEvent } from "../prompt-input/index.ts";

defineOptions({ name: "ChatApp" });
const sessions = ref<ChatSessionValue[]>([
  {
    id: "deploy",
    title: "Production deploy failure",
    messages: [
      { id: "deploy-1", role: "user", parts: [{ type: "text", text: "Why did the 09:05 deploy fail?" }] },
      {
        id: "deploy-2",
        role: "assistant",
        parts: [
          { type: "reasoning", state: "done", text: "Read the build log before answering." },
          { type: "text", state: "done", text: "The build ran out of memory while it generated **4,000 pages**. Raise the memory limit or split the prerender step." },
        ],
      },
    ],
  },
  {
    id: "release",
    title: "Release readiness",
    messages: [
      { id: "release-1", role: "user", parts: [{ type: "text", text: "Is the release ready to ship?" }] },
      { id: "release-2", role: "assistant", parts: [{ type: "text", state: "done", text: "The build and focused tests pass. Check the preview at mobile widths before you publish." }] },
    ],
  },
  { id: "new", title: "New session", messages: [] },
]);
const selectedId = ref("deploy");
const selected = computed(() => sessions.value.find((session) => session.id === selectedId.value) ?? sessions.value[0]!);
const input = ref("");
const files = ref<readonly FileUIPart[]>([]);
const status = ref<ChatStatus>("ready");
let timeout: ReturnType<typeof setTimeout> | undefined;
let nextId = 0;

function append(id: string, message: UIMessage) {
  sessions.value = sessions.value.map((session) => session.id === id ? { ...session, messages: [...session.messages, message] } : session);
}

function select(id: string) {
  stop();
  selectedId.value = id;
  input.value = "";
  files.value = [];
}

function submit({ text, files: attached }: PromptInputSubmitEvent) {
  if (status.value !== "ready") return;
  const sessionId = selectedId.value;
  const id = ++nextId;
  append(sessionId, { id: `${sessionId}-user-${id}`, role: "user", parts: [...(text ? [{ type: "text" as const, text }] : []), ...attached] });
  input.value = "";
  files.value = [];
  status.value = "submitted";
  timeout = setTimeout(() => {
    append(sessionId, { id: `${sessionId}-reply-${id}`, role: "assistant", parts: [{ type: "text", state: "done", text: "This preview does not run a model. Connect `useChat()` to send real messages." }] });
    status.value = "ready";
  }, 600);
}

function stop() {
  clearTimeout(timeout);
  status.value = "ready";
}

onBeforeUnmount(stop);
</script>

<template>
  <div data-slot="chat-app">
    <div data-slot="chat-app-layout">
      <nav data-slot="chat-app-sessions" aria-label="Chat sessions">
        <Button
          v-for="session in sessions"
          :key="session.id"
          :variant="session.id === selectedId ? 'soft' : 'ghost'"
          size="sm"
          :aria-current="session.id === selectedId ? 'page' : undefined"
          @click="select(session.id)"
        >
          <span data-slot="chat-app-session-title">{{ session.title }}</span>
        </Button>
      </nav>
      <ChatSession :session="selected" :status="status">
        <template #composer>
          <p v-if="selected.messages.length === 0" data-slot="chat-app-empty">Ask a question or attach a log file.</p>
          <PromptInput
            :key="selected.id"
            v-model="input"
            v-model:files="files"
            accept="image/*,.txt,.log"
            :status="status"
            placeholder="Message the Agent…"
            @submit="submit"
            @stop="stop"
          />
        </template>
      </ChatSession>
    </div>
  </div>
</template>
