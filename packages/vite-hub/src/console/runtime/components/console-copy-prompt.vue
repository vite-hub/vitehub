<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { useCopy } from "@vite-hub/ui";
import { useId } from "vue";

import { useConsoleToast } from "../client/toast";
import Icon from "./console-icon.vue";

const props = withDefaults(defineProps<{
  prompt: string;
  byHand?: string;
}>(), { byHand: "Do it by hand" });

const toast = useConsoleToast();
const { copied, copy } = useCopy();
const hint = useId();

async function copyPrompt(): Promise<void> {
  if (!await copy(props.prompt)) toast.show({ title: "The browser blocked the clipboard. Select the prompt and copy it." });
}
</script>

<template>
  <div class="vitehub-copy-prompt grid gap-3">
    <p class="vitehub-copy-prompt__text rounded-md bg-elevated/60 px-3 py-2.5 text-sm text-pretty text-highlighted" data-slot="copy-prompt-text">{{ prompt }}</p>
    <div class="ui-sdk flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <Button data-variant="solid" :aria-describedby="hint" @click="copyPrompt">
        <Icon :name="copied ? 'i-lucide-check' : 'i-lucide-copy'" class="size-4 shrink-0" aria-hidden="true" />
        Copy prompt
      </Button>
      <span :id="hint" class="text-xs text-pretty text-muted" aria-live="polite">
        {{ copied ? "Copied. Paste it in your coding agent." : "For your coding agent." }}
      </span>
    </div>
    <details v-if="$slots.default" class="vitehub-copy-prompt__by-hand group" data-slot="copy-prompt-by-hand">
      <summary class="inline-flex cursor-pointer items-center gap-1 rounded-sm text-sm font-medium text-muted hover:text-highlighted">
        <Icon name="i-lucide-chevron-right" class="size-4 shrink-0 transition-transform duration-150 ease-out group-open:rotate-90" aria-hidden="true" />
        {{ byHand }}
      </summary>
      <div class="grid gap-2 pt-3">
        <slot />
      </div>
    </details>
  </div>
</template>

<style>
.vitehub-copy-prompt__text {
  overflow-wrap: anywhere;
}

.vitehub-copy-prompt > .ui-sdk {
  background: transparent;
}

.vitehub-copy-prompt__by-hand > summary {
  list-style: none;
}

.vitehub-copy-prompt__by-hand > summary::-webkit-details-marker {
  display: none;
}

@media (prefers-reduced-motion: reduce) {
  .vitehub-copy-prompt__by-hand > summary > :first-child {
    transition: none;
  }
}
</style>
