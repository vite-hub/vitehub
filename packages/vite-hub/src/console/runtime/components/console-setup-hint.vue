<script setup lang="ts">
import { computed } from "vue";

import type { ConsoleDocumentHint } from "../definitions";
import { consoleHintPrompt } from "../client/prompts/problem";
import ConsoleCodeText from "./console-code-text.vue";
import ConsoleCopyPrompt from "./console-copy-prompt.vue";

const props = defineProps<{ hint: ConsoleDocumentHint; inline?: boolean }>();

const prompt = computed(() => props.inline ? undefined : consoleHintPrompt(props.hint));
</script>

<template>
  <ConsoleCopyPrompt v-if="prompt" :prompt="prompt" class="text-start">
    <p class="text-sm text-pretty text-muted">
      <ConsoleCodeText :text="hint.message" />{{ " " }}<a :href="hint.docs" target="_blank" rel="noreferrer" class="whitespace-nowrap text-highlighted underline decoration-(--ui-border-accented) underline-offset-2 hover:decoration-(--muted-foreground)">Read the docs</a>
    </p>
  </ConsoleCopyPrompt>
  <!-- One line of markup, so no space falls between code and the punctuation after it. -->
  <span v-else><ConsoleCodeText :text="hint.message" /><template v-if="hint.docs">{{ " " }}<a :href="hint.docs" target="_blank" rel="noreferrer" class="whitespace-nowrap text-highlighted underline decoration-(--ui-border-accented) underline-offset-2 hover:decoration-(--muted-foreground)">Read the docs</a></template></span>
</template>
