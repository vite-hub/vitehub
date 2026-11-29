<script setup lang="ts">
import { useHighlightedCode } from "@vite-hub/ui/highlight";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockLine,
  CodeBlockTitle,
  type CodeBlockLineKind,
} from "../code-block/index.ts";

const code = `export default defineEventHandler(async (event) => {
  const { messages } = await readBody(event);
  return streamText({ model: "anthropic/claude-sonnet-4.5", messages }).toUIMessageStreamResponse();
});`;
const lines = useHighlightedCode(code, "ts");

const patch = ` <template>
-  <p>Hello, {{ name }}</p>
+  <p class="text-sm">Hello, {{ name }}!</p>
 </template>`;

function kindOf(line: string): CodeBlockLineKind | undefined {
  if (line.startsWith("+")) return "added";
  if (line.startsWith("-")) return "removed";
  return undefined;
}
</script>

<template>
  <div data-slot="example-code-block" style="display: flex; flex-direction: column; gap: 1rem; min-width: 0; max-width: 36rem">
    <CodeBlock>
      <CodeBlockHeader>
        <CodeBlockTitle>server/api/chat.post.ts</CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton :value="code" />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent line-numbers>
        <CodeBlockLine v-for="(line, index) in lines" :key="index" :kind="index === 2 ? 'highlighted' : undefined">
          <component :is="line" />
        </CodeBlockLine>
      </CodeBlockContent>
    </CodeBlock>
    <CodeBlock size="sm">
      <CodeBlockHeader>
        <CodeBlockTitle>app/components/Greeting.vue</CodeBlockTitle>
      </CodeBlockHeader>
      <CodeBlockContent>
        <CodeBlockLine v-for="(line, index) in patch.split('\n')" :key="index" :kind="kindOf(line)">{{ line.slice(1) }}</CodeBlockLine>
      </CodeBlockContent>
    </CodeBlock>
  </div>
</template>
