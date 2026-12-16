<script setup lang="ts">
import { Icon } from "@vite-hub/ui";
</script>

<template>
  <Trace class="max-w-lg">
    <TraceLine>
      <TraceIcon><Icon name="i-lucide-search" /></TraceIcon>
      <TraceTitle>Searched for minimumReleaseAge</TraceTitle>
      <TraceDescription>3 results</TraceDescription>
    </TraceLine>
    <TraceCollapsible default-open>
      <TraceCollapsibleTrigger>
        <TraceLine>
          <TraceIcon><Icon name="i-lucide-terminal" /></TraceIcon>
          <TraceTitle>Ran node --version</TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent class="font-mono text-xs">
        v24.18.0
      </TraceCollapsibleContent>
    </TraceCollapsible>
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
