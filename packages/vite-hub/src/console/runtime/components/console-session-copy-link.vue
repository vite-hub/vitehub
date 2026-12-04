<script setup lang="ts">
import { CopyButton } from "@vite-hub/ui";
import ConsoleIcon from "./console-icon.vue";
import ConsoleTooltip from "./console-tooltip.vue";

const sessionLink = () => window.location.href;
</script>

<template>
  <ConsoleTooltip text="Copy session link">
    <CopyButton :value="sessionLink" size="xs" aria-label="Copy session link">
      <template #icon><ConsoleIcon name="i-lucide-link" data-slot="copy-button-icon" aria-hidden="true" /></template>
    </CopyButton>
  </ConsoleTooltip>
</template>
