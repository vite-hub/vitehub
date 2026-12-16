<script setup lang="ts">
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@ui-sdk/vue/dialog";
import { Icon } from "@vite-hub/ui";
const results = [
  { title: "Caching route rules | nuxt.com", url: "https://nuxt.com/docs/guide/concepts/rendering#route-rules" },
  { title: "Storage layer | nitro.build", url: "https://nitro.build/guide/storage" },
  { title: "Cache keys | developers.cloudflare.com", url: "https://developers.cloudflare.com/cache/how-to/cache-keys/" },
];
</script>

<template>
  <Trace class="w-full max-w-sm">
    <Dialog>
      <DialogTrigger>
        <TraceLine>
          <TraceIcon><Icon name="i-lucide-globe" /></TraceIcon>
          <TraceTitle>Searched the web for cache keys</TraceTitle>
          <TraceIcon><Icon name="i-lucide-chevron-right" /></TraceIcon>
        </TraceLine>
      </DialogTrigger>
      <DialogBackdrop />
      <DialogContent>
        <DialogTitle>Searched the web for cache keys</DialogTitle>
        <DialogDescription>Three results were used in the response.</DialogDescription>
        <DialogClose aria-label="Close"><Icon name="i-lucide-x" /></DialogClose>
        <Trace>
          <a v-for="result in results" :key="result.url" :href="result.url" target="_blank" rel="noreferrer">
            <TraceLine>
              <TraceIcon><Icon name="i-lucide-globe" /></TraceIcon>
              <TraceTitle>
                {{ result.title }}
                <span class="sr-only"> (opens in a new tab)</span>
              </TraceTitle>
              <TraceIcon><Icon name="i-lucide-arrow-up-right" /></TraceIcon>
            </TraceLine>
          </a>
        </Trace>
      </DialogContent>
    </Dialog>
  </Trace>
</template>
