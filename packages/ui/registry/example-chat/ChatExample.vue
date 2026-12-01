<script setup lang="ts">
import type { FileUIPart, UIMessage } from "ai";
import { ref } from "vue";
import { Chat } from "../chat/index.ts";
import { PromptInput } from "../prompt-input/index.ts";
import type { PromptInputSubmitEvent } from "../prompt-input/index.ts";

const input = ref("");
const files = ref<readonly FileUIPart[]>([]);
const messages = ref<UIMessage[]>([
  { id: "user-1", role: "user", parts: [{ type: "text", text: "Why did the 09:05 deploy fail?" }] },
  { id: "assistant-1", role: "assistant", parts: [{ type: "text", state: "done", text: "The build ran out of memory while it generated **4,000 pages**. Raise the memory limit or split the prerender step." }] },
]);

function submit({ text, files: attached }: PromptInputSubmitEvent) {
  const parts: UIMessage["parts"] = text ? [{ type: "text", text }, ...attached] : [...attached];
  messages.value = [...messages.value, { id: `user-${messages.value.length + 1}`, role: "user", parts }];
  input.value = "";
  files.value = [];
}
</script>

<template>
  <div data-slot="example-chat" style="height: 24rem; min-width: 0">
    <Chat :messages="messages">
      <template #composer>
        <PromptInput v-model="input" v-model:files="files" placeholder="Ask the Agent…" @submit="submit" />
      </template>
    </Chat>
  </div>
</template>
