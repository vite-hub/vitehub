<script setup lang="ts">
import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockHeader, CodeBlockTitle } from "@vite-hub/ui";

import { consoleAuthEventsPrompt } from "../client/prompts/connect";
import { useConsoleToast } from "../client/toast";
import ConsoleCopyPrompt from "./console-copy-prompt.vue";
import ConsoleSection from "./console-section.vue";
// Vite's dependency scan reads a line of a Vue script that starts with `import … from "…"` as an import, even inside a
// string, so the example is joined from lines.
const snippet = [
  "import { createDatabaseAuthEventStore, defineAuth } from 'vite-hub/auth'",
  "import { useDatabase } from 'vite-hub/database'",
  "",
  "export default defineAuth(() => {",
  "  const { db } = useDatabase('auth')",
  "  return {",
  "    // Keep your existing database adapter and auth options.",
  "    events: { store: createDatabaseAuthEventStore({ db }) },",
  "  }",
  "})",
].join("\n");
const prompt = consoleAuthEventsPrompt();
const toast = useConsoleToast();
</script>

<template>
  <ConsoleSection
    title="Record auth events"
    description="Activity and sign-in analytics need an event store in your Auth Definition."
    class="p-4 text-sm"
  >
    <ConsoleCopyPrompt :prompt="prompt" class="max-w-2xl">
      <p class="text-pretty text-muted">
        Add <code>events.store</code> to <code>defineAuth()</code>. This example uses a SQLite Database Definition named
        <code>auth</code>. The event store also supports Cloudflare D1. It records new events after setup.
      </p>
      <CodeBlock size="sm">
        <CodeBlockHeader>
          <CodeBlockTitle>server/auth.ts</CodeBlockTitle>
          <CodeBlockActions>
            <CodeBlockCopyButton :value="snippet" aria-label="Copy the example" color="neutral" @error="toast.error('The browser blocked the clipboard. Select the example and copy it.')" />
          </CodeBlockActions>
        </CodeBlockHeader>
        <CodeBlockContent class="text-xs">{{ snippet }}</CodeBlockContent>
      </CodeBlock>
    </ConsoleCopyPrompt>
  </ConsoleSection>
</template>
