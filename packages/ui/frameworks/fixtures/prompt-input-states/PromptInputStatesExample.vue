<script setup lang="ts">
import type { ChatStatus } from "ai";
import { ref } from "vue";
import { PromptInput, PromptInputAttach, PromptInputAttachments, PromptInputSubmit, PromptInputTextarea, PromptInputToolbar } from "../../../registry/prompt-input/index.ts";

const status = ref<ChatStatus>("ready");
const disabled = ref(false);
const readonly = ref(false);
const log = ref("Nothing yet.");
const attachClicks = ref(0);
const sendClicks = ref(0);
const sendOff = ref(false);

function sendClick() {
  sendClicks.value++;
  log.value = "Send clicked.";
}

function stop() {
  status.value = "ready";
  log.value = "Stopped.";
}
</script>

<template>
  <div data-slot="example-prompt-input-states" style="display: flex; flex-direction: column; gap: 0.5rem; max-width: 32rem">
    <PromptInput default-value="Draft" :status="status" :disabled="disabled" :readonly="readonly" @submit="log = `Sent: ${$event.text}`" @stop="stop">
      <PromptInputAttachments />
      <PromptInputTextarea />
      <PromptInputToolbar>
        <PromptInputAttach @click="attachClicks++" />
        <PromptInputSubmit :disabled="sendOff" @click="sendClick" />
      </PromptInputToolbar>
    </PromptInput>
    <div>
      <button type="button" @click="disabled = !disabled">Toggle disabled</button>
      <button type="button" @click="readonly = !readonly">Toggle busy</button>
      <button type="button" @click="status = 'streaming'">Stream</button>
      <button type="button" @click="sendOff = !sendOff">Toggle send off</button>
    </div>
    <p data-slot="example-prompt-input-states-log" role="status">{{ log }}</p>
    <p data-slot="example-prompt-input-states-clicks">{{ `attach ${attachClicks}, send ${sendClicks}` }}</p>
  </div>
</template>
