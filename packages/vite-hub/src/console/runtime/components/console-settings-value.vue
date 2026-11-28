<script setup lang="ts">
import { CopyButton } from "@vite-hub/ui";
import { useConsoleToast } from "../client/toast";

/**
 * A value that the Console reads and does not change, such as an ID. A value with `copy` sits in a field-shaped box with
 * a copy button. Without `copy` it is plain text, so it does not look like a disabled field.
 */
const props = defineProps<{
  value?: string;
  label: string;
  mono?: boolean;
  copy?: boolean;
  /** A skeleton holds the place of a value that has not loaded. */
  loading?: boolean;
}>();

const toast = useConsoleToast();

function copyFailed(): void {
  toast.show({ title: "The browser blocked the clipboard. Select the value and copy it." });
}
</script>

<template>
  <div class="vitehub-settings-value" :data-copy="copy ? '' : undefined">
    <USkeleton v-if="loading" class="h-3 w-40" />
    <span v-else class="min-w-0 flex-1 truncate" :class="mono ? 'font-mono text-[0.8125rem]' : ''"><slot>{{ value }}</slot></span>
    <UTooltip v-if="copy && value && !loading" :text="`Copy ${label.toLowerCase()}`">
      <CopyButton :value="value" size="xs" color="neutral" :aria-label="`Copy ${label.toLowerCase()}`" @error="copyFailed" />
    </UTooltip>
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
</style>
