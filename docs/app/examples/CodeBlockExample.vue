<script setup lang="ts">
import { Button, Icon, useHighlightedCode } from "@vite-hub/ui";

const code = `import { streamText } from "ai";

export default defineEventHandler(async (event) => {
  const { messages } = await readBody(event);

  const result = streamText({
    model: "anthropic/claude-sonnet-4.5",
    system: "You are a helpful assistant. Answer in one short paragraph.",
    messages,
  });

  return result.toUIMessageStreamResponse();
});`;

const wrap = ref(false);
const lines = useHighlightedCode(code, "ts");

function download(value: string, filename: string) {
  const url = URL.createObjectURL(new Blob([value], { type: "text/plain" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
</script>

<template>
  <div class="flex w-full max-w-lg flex-col gap-4">
    <CodeBlock>
      <CodeBlockHeader>
        <CodeBlockTitle><Icon name="i-lucide-file-code" />server/api/chat.post.ts</CodeBlockTitle>
        <CodeBlockActions>
          <Button
            variant="ghost"
            size="xs"
            aria-label="Wrap lines"
            :aria-pressed="wrap"
            class="aria-pressed:text-highlighted"
            @click="wrap = !wrap"
          >
            <template #icon><Icon name="i-lucide-text-align-start" /></template>
          </Button>
          <Button
            variant="ghost"
            size="xs"
            aria-label="Download"
            @click="download(code, 'chat.post.ts')"
          >
            <template #icon><Icon name="i-lucide-download" /></template>
          </Button>
          <CodeBlockCopyButton :value="code" />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent :wrap="wrap" line-numbers>
        <CodeBlockLine
          v-for="(line, index) in lines"
          :key="index"
          :kind="index >= 5 && index <= 9 ? 'highlighted' : undefined"
        >
          <component :is="line" />
        </CodeBlockLine>
      </CodeBlockContent>
    </CodeBlock>
  </div>
</template>
