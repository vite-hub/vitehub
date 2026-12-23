<script setup lang="ts">
import { ArrowUp, LoaderCircle, RefreshCw, Square } from "@lucide/vue";
import { computed, useAttrs } from "vue";
import { usePromptInput } from "./context.ts";
import { submitView } from "./core.ts";
import type { PromptInputSubmitProps, PromptInputSubmitSlots } from "./types.ts";

defineOptions({ inheritAttrs: false });
const { disabled = false } = defineProps<PromptInputSubmitProps>();
defineSlots<PromptInputSubmitSlots>();
const attrs = useAttrs();
const context = usePromptInput();

const status = computed(() => context?.status.value ?? "ready");
const view = computed(() => submitView({
  status: status.value,
  canSubmit: context?.canSubmit.value ?? false,
  preparing: context?.preparing.value ?? false,
  readonly: context?.readonly.value ?? false,
  disabled: context?.disabled.value ?? false,
  submitLabel: context?.submitLabel.value,
}));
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
      :data-variant="view.variant"
      :data-loading="view.loading ? '' : undefined"
      :aria-label="view.label"
      :disabled="disabled || view.inactive || view.loading"
      @click="context.press()"
    >
      <slot v-bind="scope">
        <LoaderCircle v-if="view.loading" class="vh-prompt-input-spinner" data-slot="prompt-input-submit-icon" aria-hidden="true" />
        <ArrowUp v-else-if="status === 'ready'" data-slot="prompt-input-submit-icon" aria-hidden="true" />
        <RefreshCw v-else-if="status === 'error'" data-slot="prompt-input-submit-icon" aria-hidden="true" />
        <Square v-else data-slot="prompt-input-submit-icon" aria-hidden="true" />
      </slot>
    </button>
  </template>
</template>
