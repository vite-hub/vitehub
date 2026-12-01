<script setup lang="ts">
import { CopyButton } from "@vite-hub/ui";
import { useConsoleToast } from "../client/toast";
import ConsoleTooltip from "./console-tooltip.vue";

const props = defineProps<{
  value?: string;
  label: string;
  mono?: boolean;
  copy?: boolean;
  wrap?: boolean;
  loading?: boolean;
}>();

const toast = useConsoleToast();

function copyFailed(): void {
  toast.show({ title: "The browser blocked the clipboard. Select the value and copy it." });
}
</script>

<template>
  <div class="vitehub-settings-value" :data-copy="copy ? '' : undefined">
    <div v-if="loading" data-slot="skeleton" aria-hidden="true" class="h-3 w-40" />
    <span v-else class="min-w-0 flex-1" :class="[mono ? 'font-mono text-[0.8125rem]' : '', wrap ? 'break-all py-1.5' : 'truncate']"><slot>{{ value }}</slot></span>
    <ConsoleTooltip v-if="copy && value && !loading" :text="`Copy ${label.toLowerCase()}`">
      <CopyButton :value="value" size="xs" class="vitehub-settings-value__copy" :aria-label="`Copy ${label.toLowerCase()}`" @error="copyFailed" />
    </ConsoleTooltip>
  </div>
</template>

<style>
.vitehub-settings-value {
  align-items: center;
  color: var(--foreground);
  display: flex;
  font-size: 0.875rem;
  gap: 0.5rem;
  max-width: 26.25rem;
  min-height: 2rem;
}

.vitehub-settings-value[data-copy] {
  background: var(--ui-bg-muted);
  border: 1px solid var(--border);
  border-radius: 0.375rem;
  padding: 0 0.1875rem 0 0.625rem;
}

@media (pointer: coarse) {
  .vitehub-settings-value[data-copy] {
    min-height: 2.75rem;
    padding-right: 0;
  }

  .vitehub-settings-value__copy {
    justify-content: center;
    min-height: 2.75rem;
    min-width: 2.75rem;
  }
}
</style>
