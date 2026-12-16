<script setup lang="ts">
import { Icon } from "@vite-hub/ui";
</script>

<template>
  <Trace class="w-full max-w-sm">
    <TraceLine>
      <TraceIcon><Icon name="i-lucide-search" /></TraceIcon>
      <TraceTitle>Searched for minimumReleaseAge</TraceTitle>
    </TraceLine>
    <TraceLine>
      <TraceIcon><Icon name="i-lucide-file-text" /></TraceIcon>
      <TraceTitle>Read pnpm-workspace.yaml</TraceTitle>
    </TraceLine>
    <TraceLine>
      <TraceIcon><Icon name="i-lucide-terminal" /></TraceIcon>
      <TraceTitle>Ran pnpm install</TraceTitle>
    </TraceLine>
  </Trace>
</template>
