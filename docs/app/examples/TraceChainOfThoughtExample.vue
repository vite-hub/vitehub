<script setup lang="ts">
import { Icon } from "@vite-hub/ui";
</script>

<template>
  <div class="w-full max-w-sm">
    <TraceCollapsible default-open>
      <TraceCollapsibleTrigger>
        <TraceLine status="running">
          <TraceTitle>Looking into the slow deploy</TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <Trace>
          <TraceCollapsible>
            <TraceCollapsibleTrigger>
              <TraceLine>
                <TraceIcon><Icon name="i-lucide-search" /></TraceIcon>
                <TraceTitle>Searched for the checkout build log</TraceTitle>
              </TraceLine>
            </TraceCollapsibleTrigger>
            <TraceCollapsibleContent class="flex flex-wrap gap-1.5">
              <span data-slot="vh-badge">
                dash.cloudflare.com
              </span>
              <span data-slot="vh-badge">
                github.com
              </span>
            </TraceCollapsibleContent>
          </TraceCollapsible>
          <a href="#chain-of-thought">
            <TraceLine>
              <TraceIcon><Icon name="i-lucide-file-text" /></TraceIcon>
              <TraceTitle>Read the last twelve deploys</TraceTitle>
              <TraceIcon><Icon name="i-lucide-chevron-right" /></TraceIcon>
            </TraceLine>
          </a>
          <TraceCollapsible>
            <TraceCollapsibleTrigger>
              <TraceLine status="running">
                <TraceIcon><Icon name="i-lucide-search" /></TraceIcon>
                <TraceTitle>Searching for the cache key</TraceTitle>
              </TraceLine>
            </TraceCollapsibleTrigger>
            <TraceCollapsibleContent>
              <CodeBlock size="sm">
                <CodeBlockContent wrap class="max-h-64">cache key image optimization</CodeBlockContent>
              </CodeBlock>
            </TraceCollapsibleContent>
          </TraceCollapsible>
        </Trace>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  </div>
</template>
