<script setup lang="ts">
import { Icon } from "@vite-hub/ui";
</script>

<template>
  <Trace class="w-full max-w-sm">
    <TraceLine>
      <TraceIcon><Icon name="i-lucide-circle-check" /></TraceIcon>
      <TraceTitle>Ran pnpm install</TraceTitle>
    </TraceLine>
    <TraceLine status="error">
      <TraceIcon><Icon name="i-lucide-circle-alert" /></TraceIcon>
      <TraceTitle>Failed to run pnpm lint</TraceTitle>
    </TraceLine>
    <TraceLine status="running">
      <TraceIcon><Icon name="i-lucide-circle-dashed" /></TraceIcon>
      <TraceTitle>Running pnpm build</TraceTitle>
    </TraceLine>
    <TraceLine status="pending">
      <TraceIcon><Icon name="i-lucide-circle" /></TraceIcon>
      <TraceTitle>Run pnpm test</TraceTitle>
    </TraceLine>
  </Trace>
</template>
