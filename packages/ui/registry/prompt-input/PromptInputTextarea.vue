<script setup lang="ts">
import { onMounted, ref } from "vue";
import { usePromptInput } from "./context.ts";
import { pastedFiles, sendsOnEnter } from "./core.ts";
import { touchOnly } from "./files.ts";

const context = usePromptInput();
const touch = ref(false);
onMounted(() => {
  touch.value = touchOnly();
});

function onKeydown(event: KeyboardEvent) {
  if (!context || !sendsOnEnter(event)) return;
  event.preventDefault();
  if (context.status.value === "ready" && !context.disabled.value && !context.readonly.value) context.requestSubmit();
}

async function onPaste(event: ClipboardEvent) {
  const clipboard = event.clipboardData;
  if (!context?.takesFiles.value || !clipboard) return;
  const files = pastedFiles(clipboard);
  if (files.length > 0) await context.addFiles(files, () => event.preventDefault());
}

function onInput(event: Event) {
  if (context && event.target instanceof HTMLTextAreaElement) context.text.value = event.target.value;
}
</script>

<template>
  <textarea
    v-if="context"
    data-slot="prompt-input-textarea"
    :aria-label="context.label.value"
    :enterkeyhint="touch ? 'enter' : 'send'"
    :placeholder="context.placeholder.value"
    :aria-busy="context.readonly.value ? 'true' : undefined"
    :disabled="context.disabled.value"
    :readonly="context.readonly.value"
    rows="1"
    :value="context.text.value"
    @input="onInput"
    @keydown="onKeydown"
    @paste="onPaste"
  />
</template>
