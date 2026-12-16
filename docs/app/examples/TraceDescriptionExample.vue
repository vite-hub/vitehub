<script setup lang="ts">
import { Icon } from "@vite-hub/ui";
</script>

<template>
  <Trace class="w-full max-w-sm">
    <TraceLine>
      <TraceIcon><Icon name="i-lucide-square-pen" /></TraceIcon>
      <TraceTitle>Edited app/components/settings/NotificationForm.vue</TraceTitle>
      <TraceDescription class="font-mono">+48 −12</TraceDescription>
    </TraceLine>
    <TraceLine>
      <TraceIcon><Icon name="i-lucide-terminal" /></TraceIcon>
      <TraceTitle>Ran pnpm test</TraceTitle>
      <TraceDescription>14 s</TraceDescription>
    </TraceLine>
    <TraceLine>
      <TraceIcon><Icon name="i-lucide-search" /></TraceIcon>
      <TraceTitle>Searched for useChat</TraceTitle>
      <TraceDescription>8 results</TraceDescription>
    </TraceLine>
  </Trace>
</template>
