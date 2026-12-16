<script setup lang="ts">
import { Icon } from "@vite-hub/ui";
</script>

<template>
  <div class="w-full max-w-sm">
    <TraceCollapsible default-open>
      <TraceCollapsibleTrigger>
        <TraceLine status="error">
          <TraceTitle>Worked for 2m 4s, 1 command failed</TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent class="flex flex-col gap-2">
        <Trace>
          <TraceCollapsible>
            <TraceCollapsibleTrigger>
              <TraceLine>
                <TraceIcon><Icon name="i-lucide-brain" /></TraceIcon>
                <TraceTitle>Thought</TraceTitle>
                <TraceDescription>12 s</TraceDescription>
              </TraceLine>
            </TraceCollapsibleTrigger>
            <TraceCollapsibleContent class="whitespace-pre-wrap">
              I should check which package managers are installed before I scaffold anything.
            </TraceCollapsibleContent>
          </TraceCollapsible>
          <TraceCollapsible default-open>
            <TraceCollapsibleTrigger>
              <TraceLine status="error">
                <TraceIcon><Icon name="i-lucide-terminal" /></TraceIcon>
                <TraceTitle>Ran 2 commands, 1 failed</TraceTitle>
              </TraceLine>
            </TraceCollapsibleTrigger>
            <TraceCollapsibleContent>
              <Trace>
                <TraceLine>
                  <TraceIcon><Icon name="i-lucide-terminal" /></TraceIcon>
                  <TraceTitle>Ran node --version</TraceTitle>
                </TraceLine>
                <TraceCollapsible>
                  <TraceCollapsibleTrigger>
                    <TraceLine status="error">
                      <TraceIcon><Icon name="i-lucide-terminal" /></TraceIcon>
                      <TraceTitle>Failed to run pnpm --version</TraceTitle>
                    </TraceLine>
                  </TraceCollapsibleTrigger>
                  <TraceCollapsibleContent>
                    <CodeBlock size="sm" tone="error">
                      <CodeBlockContent wrap class="max-h-64">command not found: pnpm</CodeBlockContent>
                    </CodeBlock>
                  </TraceCollapsibleContent>
                </TraceCollapsible>
              </Trace>
            </TraceCollapsibleContent>
          </TraceCollapsible>
        </Trace>
        <p class="text-sm text-default">
          Node is installed and pnpm is not. Reading the Nuxt config.
        </p>
        <Trace>
          <a href="#whole-turn">
            <TraceLine>
              <TraceIcon><Icon name="i-lucide-file-text" /></TraceIcon>
              <TraceTitle>Read nuxt.config.ts</TraceTitle>
              <TraceIcon><Icon name="i-lucide-chevron-right" /></TraceIcon>
            </TraceLine>
          </a>
        </Trace>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  </div>
</template>
