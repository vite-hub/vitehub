<script setup lang="ts">
import { CopyButton } from "@vite-hub/ui";
import ConsoleIcon from "./console-icon.vue";

const sessionLink = () => window.location.href;
</script>

<template>
  <UTooltip text="Copy session link">
    <CopyButton :value="sessionLink" size="xs" aria-label="Copy session link">
      <template #icon><ConsoleIcon name="i-lucide-link" data-slot="copy-button-icon" aria-hidden="true" /></template>
    </CopyButton>
  </UTooltip>
</template>
