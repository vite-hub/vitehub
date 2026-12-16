<script setup lang="ts">
import { Icon } from "@vite-hub/ui";
</script>

<template>
  <Trace class="w-full max-w-sm">
    <a href="#link">
      <TraceLine>
        <TraceIcon><Icon name="i-lucide-file-text" /></TraceIcon>
        <TraceTitle>Read server/api/chat.post.ts</TraceTitle>
        <TraceIcon><Icon name="i-lucide-chevron-right" /></TraceIcon>
      </TraceLine>
    </a>
    <a href="https://nuxt.com/docs/getting-started/installation" target="_blank" rel="noreferrer">
      <TraceLine>
        <TraceIcon><Icon name="i-lucide-globe" /></TraceIcon>
        <TraceTitle>
          Installation | nuxt.com
          <span class="sr-only"> (opens in a new tab)</span>
        </TraceTitle>
        <TraceIcon><Icon name="i-lucide-arrow-up-right" /></TraceIcon>
      </TraceLine>
    </a>
  </Trace>
</template>
