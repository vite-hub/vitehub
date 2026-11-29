<script setup lang="ts">
import { ArrowUp, LoaderCircle, RefreshCw, Square } from "@lucide/vue";
import { computed, useAttrs } from "vue";
import { usePromptInput } from "./context.ts";
import type { PromptInputSubmitSlots } from "./types.ts";

defineOptions({ inheritAttrs: false });
defineSlots<PromptInputSubmitSlots>();
const attrs = useAttrs();
const context = usePromptInput();

const labels = { error: "Retry prompt", ready: "Send prompt", streaming: "Stop response", submitted: "Stop response" } as const;
const status = computed(() => context?.status.value ?? "ready");
const label = computed(() => (status.value === "ready" && context?.submitLabel.value) || labels[status.value]);
const loading = computed(() => status.value === "ready" && Boolean(context?.preparing.value || context?.readonly.value));
const inactive = computed(() => (status.value === "ready" && !context?.canSubmit.value) || (status.value === "error" && Boolean(context?.disabled.value)));
const variant = computed(() => (status.value === "ready" && !context?.canSubmit.value ? "soft" : "solid"));
const scope = computed(() => ({ canSubmit: context?.canSubmit.value ?? false, preparing: context?.preparing.value ?? false, status: status.value }));
</script>

<template>
  <template v-if="context">
    <span data-slot="prompt-input-spacer" />
    <button
      v-bind="attrs"
      type="button"
      data-slot="prompt-input-submit"
      :data-status="status"
      :data-variant="variant"
      :data-loading="loading ? '' : undefined"
      :aria-label="label"
      :disabled="inactive || loading"
      @click="context.press()"
    >
      <slot v-bind="scope">
        <LoaderCircle v-if="loading" class="vh-prompt-input-spinner" data-slot="prompt-input-submit-icon" aria-hidden="true" />
        <ArrowUp v-else-if="status === 'ready'" data-slot="prompt-input-submit-icon" aria-hidden="true" />
        <RefreshCw v-else-if="status === 'error'" data-slot="prompt-input-submit-icon" aria-hidden="true" />
        <Square v-else data-slot="prompt-input-submit-icon" aria-hidden="true" />
      </slot>
    </button>
  </template>
</template>
