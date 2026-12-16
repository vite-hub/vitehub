<script setup lang="ts">
import { Icon } from "@vite-hub/ui";
const sources = [
  { href: "https://nuxt.com/docs/getting-started/installation", title: "Installation | nuxt.com" },
  { href: "https://www.npmjs.com/package/nuxi", title: "nuxi | npmjs.com" },
  { href: "https://pnpm.io/settings#minimumreleaseage", title: "Settings: minimumReleaseAge | pnpm.io" },
];
</script>

<template>
  <div class="w-full max-w-sm">
    <TraceCollapsible default-open>
      <TraceCollapsibleTrigger>
        <TraceLine>
          <TraceIcon><Icon name="i-lucide-globe" /></TraceIcon>
          <TraceTitle>Used {{ sources.length }} sources</TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <Trace>
          <a v-for="source in sources" :key="source.href" :href="source.href" target="_blank" rel="noreferrer">
            <TraceLine>
              <TraceIcon><Icon name="i-lucide-globe" /></TraceIcon>
              <TraceTitle>
                {{ source.title }}
                <span class="sr-only"> (opens in a new tab)</span>
              </TraceTitle>
              <TraceIcon><Icon name="i-lucide-arrow-up-right" /></TraceIcon>
            </TraceLine>
          </a>
        </Trace>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  </div>
</template>
