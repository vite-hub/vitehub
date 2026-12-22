<script setup lang="ts">
import type { ChatStatus } from "ai";
import { ref } from "vue";
import { PromptInput } from "../../../registry/prompt-input/index.ts";

const status = ref<ChatStatus>("ready");
const disabled = ref(false);
const readonly = ref(false);
const log = ref("Nothing yet.");

function stop() {
  status.value = "ready";
  log.value = "Stopped.";
}
</script>

<template>
  <div data-slot="example-prompt-input-states" style="display: flex; flex-direction: column; gap: 0.5rem; max-width: 32rem">
    <PromptInput default-value="Draft" :status="status" :disabled="disabled" :readonly="readonly" @submit="log = `Sent: ${$event.text}`" @stop="stop" />
    <div>
      <button type="button" @click="disabled = !disabled">Toggle disabled</button>
      <button type="button" @click="readonly = !readonly">Toggle busy</button>
      <button type="button" @click="status = 'streaming'">Stream</button>
    </div>
    <p data-slot="example-prompt-input-states-log" role="status">{{ log }}</p>
  </div>
</template>
